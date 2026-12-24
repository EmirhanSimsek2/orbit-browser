import { clipboard, ClipboardItem } from 'electron';

/** A copied password leaves the clipboard after this time. */
const CLEAR_AFTER_MS = 60_000;
/** Windows keeps a clipboard entry with this format out of its history (Win+V) and cloud sync. */
export const NO_HISTORY_FORMAT =
  'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';

/** Puts a password on the clipboard for a short time. */
export class SecretClipboard {
  private copied: { text: string; timer: NodeJS.Timeout } | null = null;

  async copy(text: string): Promise<void> {
    // One write() is atomic, so the history never sees the text without the marker
    await clipboard.write([new ClipboardItem({ 'text/plain': text, [NO_HISTORY_FORMAT]: '1' })]);
    if (this.copied) clearTimeout(this.copied.timer);
    const timer = setTimeout(() => void this.clear(), CLEAR_AFTER_MS);
    timer.unref();
    this.copied = { text, timer };
  }

  /** Clears the clipboard, unless the user has copied something else since. */
  async clear(): Promise<void> {
    const copied = this.copied;
    if (!copied) return;
    clearTimeout(copied.timer);
    this.copied = null;
    try {
      if ((await clipboard.readText()) === copied.text) clipboard.clear();
    } catch (err) {
      console.error('[SecretClipboard] Could not clear the clipboard:', err);
    }
  }
}
