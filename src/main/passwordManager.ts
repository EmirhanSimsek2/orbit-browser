import type { IpcMainEvent, WebContents } from 'electron';
import { PAGE_IPC } from '../shared/ipc';
import type { PasswordAnswer, PasswordOffer } from '../shared/types';
import { isTopFrameOf } from './ipcSecurity';
import { type PasswordStore, toLoginOrigin } from './passwordStore';
import { createId } from './storage';

/** A submitted login whose outcome is still unknown is forgotten after this time. */
const PENDING_LOGIN_MS = 60_000;
/** A save question older than this goes away with the next navigation. */
const SAVE_OFFER_MS = 60_000;
/** Even without navigation, do not keep a plaintext save offer in RAM indefinitely. */
const SAVE_OFFER_TTL_MS = 5 * 60_000;
const MAX_USERNAME_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 1024;

interface Login {
  origin: string;
  username: string;
  password: string;
}

interface PageLogins {
  tabId: string;
  wc: WebContents;
  /** Submitted, but not known to be right yet. */
  pending: (Login & { leftPage: boolean; timer: NodeJS.Timeout }) | null;
  saveOffer: (Login & { id: string; kind: 'save' | 'update'; at: number; timer: NodeJS.Timeout }) | null;
  form: { origin: string; hasPassword: boolean } | null;
  /** How far the user has filled (or refused to fill) the form of the current document. */
  filled: 'none' | 'username' | 'all';
}

/**
 * Follows the logins of every page: asks to save a submitted one and fills a saved one when the user
 * says so. Pages only report; they never get a password unless the user picks it for that very origin.
 */
export class PasswordManager {
  private pages = new Map<string, PageLogins>();

  constructor(
    private store: PasswordStore,
    private callbacks: {
      isSavingEnabled: () => boolean;
      onOffersChanged: () => void;
      onToast: (message: string) => void;
    }
  ) {}

  attach(tabId: string, wc: WebContents): void {
    const page: PageLogins = { tabId, wc, pending: null, saveOffer: null, form: null, filled: 'none' };
    this.pages.set(tabId, page);

    const listen = (channel: string, handler: (origin: string | null, ...args: unknown[]) => void) =>
      wc.ipc.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        // The origin always comes from the browser, never from the message
        if (isTopFrameOf(event, wc)) handler(toLoginOrigin(event.senderFrame?.origin ?? ''), ...args);
      });

    listen(PAGE_IPC.LOGIN_FORM, (origin, fillable, hasPasswordField) => {
      const canFill = fillable === 'password' || fillable === 'username';
      page.form = origin && canFill ? { origin, hasPassword: fillable === 'password' } : null;
      if (page.pending?.leftPage) {
        // Back at a login form of the same site: the password was wrong
        if (hasPasswordField && origin === page.pending.origin) this.dropPending(page);
        else void this.offerToSave(page);
      }
      this.callbacks.onOffersChanged();
    });

    listen(PAGE_IPC.LOGIN_ATTEMPT, (origin, username, password) => {
      if (!origin || typeof username !== 'string' || typeof password !== 'string') return;
      if (!password || password.length > MAX_PASSWORD_LENGTH || username.length > MAX_USERNAME_LENGTH) return;
      this.dropPending(page);
      page.filled = 'all';
      // A private workspace must leave nothing on disk
      if (this.callbacks.isSavingEnabled() && wc.session.isPersistent() && !this.store.getNeverOrigins().includes(origin)) {
        const timer = setTimeout(() => this.dropPending(page), PENDING_LOGIN_MS);
        timer.unref();
        page.pending = { origin, username, password, leftPage: false, timer };
      }
      this.callbacks.onOffersChanged();
    });

    listen(PAGE_IPC.LOGIN_DONE, () => {
      page.form = null;
      void this.offerToSave(page);
      this.callbacks.onOffersChanged();
    });

    wc.on('did-navigate', () => {
      page.form = null;
      page.filled = 'none';
      if (page.pending) page.pending.leftPage = true;
      if (page.saveOffer && Date.now() - page.saveOffer.at > SAVE_OFFER_MS) this.dropSaveOffer(page);
      this.callbacks.onOffersChanged();
    });
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) wc.send(PAGE_IPC.CHECK_FORM);
    });
    wc.once('destroyed', () => {
      this.dropPending(page);
      this.dropSaveOffer(page);
      if (this.pages.get(tabId) === page) this.pages.delete(tabId);
      this.callbacks.onOffersChanged();
    });
  }

  private dropPending(page: PageLogins): void {
    if (page.pending) clearTimeout(page.pending.timer);
    page.pending = null;
  }

  private dropSaveOffer(page: PageLogins): void {
    if (page.saveOffer) clearTimeout(page.saveOffer.timer);
    page.saveOffer = null;
  }

  /** The submitted login seems to have worked. Ask only when it is new or has a new password. */
  private async offerToSave(page: PageLogins): Promise<void> {
    if (!page.pending) return;
    const { origin, password } = page.pending;
    let { username } = page.pending;
    this.dropPending(page);

    const saved = this.store.list(origin);
    // A form without a username (e.g. "change password") can only mean the one saved account
    if (!username && saved.length === 1) username = saved[0].username;
    const known = saved.find((e) => e.username === username);
    if (known && (await this.store.reveal(known.id)) === password) return;
    if (this.pages.get(page.tabId) !== page) return; // closed meanwhile

    this.dropSaveOffer(page);
    const timer = setTimeout(() => {
      if (!page.saveOffer) return;
      this.dropSaveOffer(page);
      this.callbacks.onOffersChanged();
    }, SAVE_OFFER_TTL_MS);
    timer.unref();
    page.saveOffer = {
      id: createId('offer'), kind: known ? 'update' : 'save', at: Date.now(), origin, username, password, timer,
    };
    this.callbacks.onOffersChanged();
  }

  /** What to ask above the pages on screen. Never contains a password. */
  getOffers(visibleTabIds: ReadonlySet<string>): PasswordOffer[] {
    const offers: PasswordOffer[] = [];
    for (const page of this.pages.values()) {
      if (!visibleTabIds.has(page.tabId)) continue;
      const { tabId, saveOffer, form, filled } = page;
      if (saveOffer) {
        const { id, kind, origin, username } = saveOffer;
        offers.push({ id, tabId, kind, site: siteName(origin), accounts: [{ id: '', username }] });
      } else if (form && (filled === 'none' || (filled === 'username' && form.hasPassword))) {
        const accounts = this.store.list(form.origin).map(({ id, username }) => ({ id, username }));
        if (accounts.length > 0) {
          offers.push({ id: fillOfferId(tabId), tabId, kind: 'fill', site: siteName(form.origin), accounts });
        }
      }
    }
    return offers;
  }

  async answer(offerId: string, answer: PasswordAnswer): Promise<void> {
    const page = [...this.pages.values()].find(
      (p) => p.saveOffer?.id === offerId || fillOfferId(p.tabId) === offerId
    );
    if (!page) return;
    const offer = page.saveOffer;
    if (offer?.id !== offerId) {
      page.filled = 'all';
    } else {
      const ok =
        answer === 'save'
          ? await this.store.save(offer.origin, offer.username, offer.password)
          : answer === 'never'
            ? this.store.setNever(offer.origin, true)
            : true;
      // On failure the question stays, so the user can try again
      if (ok && page.saveOffer === offer) this.dropSaveOffer(page);
      if (!ok) this.callbacks.onToast('Şifre bilgisi kaydedilemedi. Disk alanını ve izinleri kontrol edin.');
      else if (answer === 'save') this.callbacks.onToast('Şifre kaydedildi.');
    }
    this.callbacks.onOffersChanged();
  }

  /** Logins that may be filled into the page now open in this tab. */
  getAccounts(tabId: string): Array<{ id: string; username: string }> {
    const origin = this.currentOrigin(tabId);
    return origin ? this.store.list(origin).map(({ id, username }) => ({ id, username })) : [];
  }

  private currentOrigin(tabId: string): string | null {
    const wc = this.pages.get(tabId)?.wc;
    return wc && !wc.isDestroyed() ? toLoginOrigin(wc.mainFrame.origin) : null;
  }

  /** Only ever called for a click of the user. Resolves true when the login was sent to the page. */
  async fill(tabId: string, entryId: string): Promise<boolean> {
    const page = this.pages.get(tabId);
    const entry = this.store.list().find((e) => e.id === entryId);
    if (!page || !entry || this.currentOrigin(tabId) !== entry.origin) return false;
    const password = await this.store.reveal(entryId);
    if (password === null) {
      this.callbacks.onToast('Bu şifre çözülemedi. Elle girip yeniden kaydedin.');
      return false;
    }
    // The page may have changed while decrypting; the preload checks the origin once more
    if (this.pages.get(tabId) !== page || this.currentOrigin(tabId) !== entry.origin) return false;
    page.wc.send(PAGE_IPC.FILL, { origin: entry.origin, username: entry.username, password });
    page.filled = page.form && !page.form.hasPassword ? 'username' : 'all';
    this.callbacks.onOffersChanged();
    return true;
  }
}

const fillOfferId = (tabId: string) => `fill-${tabId}`;

/** Host for the UI; an unencrypted site keeps its `http://` so that it stands out. */
function siteName(origin: string): string {
  return origin.replace(/^https:\/\//, '');
}
