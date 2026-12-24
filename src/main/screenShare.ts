import { desktopCapturer, type DesktopCapturerSource, type WebContents } from 'electron';
import type { ScreenShareAnswer, ScreenShareRequest } from '../shared/types';
import { createId } from './storage';

const THUMBNAIL_SIZE = { width: 320, height: 180 };
/** A window title is free text of another program; the dialog needs only its start. */
const MAX_SOURCE_NAME_LENGTH = 120;

export interface ScreenShareChoice {
  source: DesktopCapturerSource;
  /** Everything the computer plays, not only the shared window. */
  systemAudio: boolean;
}

/**
 * Asks the user which screen or window a page may see. The answer is never remembered, one question is open
 * at a time, and the question goes away with its page.
 */
export class ScreenSharePrompt {
  private pending: { id: string; finish: (answer: ScreenShareAnswer | null) => void } | null = null;
  private busy = false;

  constructor(
    private callbacks: {
      onRequest: (request: ScreenShareRequest) => void;
      onCancelled: (requestId: string) => void;
    }
  ) {}

  async ask(
    wc: WebContents,
    page: { host: string; embedderHost: string | null; wantsAudio: boolean }
  ): Promise<ScreenShareChoice | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: THUMBNAIL_SIZE,
      });
      if (wc.isDestroyed() || sources.length === 0) return null;
      const answer = await this.waitForAnswer(wc, {
        requestId: createId('share'),
        ...page,
        sources: sources.map((s) => ({
          id: s.id,
          kind: s.id.startsWith('screen:') ? 'screen' : 'window',
          name: s.name.slice(0, MAX_SOURCE_NAME_LENGTH),
          thumbnail: s.thumbnail.isEmpty()
            ? ''
            : `data:image/jpeg;base64,${s.thumbnail.toJPEG(70).toString('base64')}`,
        })),
      });
      // Only something that was on offer can be chosen
      const source = answer && sources.find((s) => s.id === answer.sourceId);
      if (!source || wc.isDestroyed()) return null;
      return { source, systemAudio: page.wantsAudio && answer.systemAudio };
    } catch (err) {
      console.error('[ScreenShare] Could not list the screens:', err);
      return null;
    } finally {
      this.busy = false;
    }
  }

  private waitForAnswer(wc: WebContents, request: ScreenShareRequest): Promise<ScreenShareAnswer | null> {
    return new Promise((resolve) => {
      const pageGone = () => {
        this.callbacks.onCancelled(request.requestId);
        finish(null);
      };
      const finish = (answer: ScreenShareAnswer | null) => {
        this.pending = null;
        wc.off('destroyed', pageGone);
        wc.off('did-navigate', pageGone);
        resolve(answer);
      };
      this.pending = { id: request.requestId, finish };
      wc.once('destroyed', pageGone);
      wc.once('did-navigate', pageGone);
      this.callbacks.onRequest(request);
    });
  }

  answer(requestId: string, answer: ScreenShareAnswer | null): void {
    if (this.pending?.id === requestId) this.pending.finish(answer);
  }

  /** The shell lost the question, e.g. after a reload. */
  cancel(): void {
    this.pending?.finish(null);
  }
}
