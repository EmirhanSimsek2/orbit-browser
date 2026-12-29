import type { IpcMainEvent, WebContents } from 'electron';
import { PAGE_IPC } from '../shared/ipc';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { PasswordAccountOption, PasswordAnswer, PasswordOffer, UiLanguage } from '../shared/types';
import { isTopFrameOf } from './ipcSecurity';
import { matchOriginKind } from './passwordExtras';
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
/** Upper bound on cached page-origin lookups; entries hold metadata only (no secrets). */
const MAX_MATCH_CACHE_ORIGINS = 128;

interface Login {
  origin: string;
  username: string;
  password: string;
}

interface PageLogins {
  tabId: string;
  /** For an OAuth popup, the tab that opened it so offers appear above that tab. */
  ownerTabId: string;
  wc: WebContents;
  /** Submitted, but not known to be right yet. */
  pending: (Login & { leftPage: boolean; timer: NodeJS.Timeout }) | null;
  saveOffer: (Login & { id: string; kind: 'save' | 'update'; at: number; timer: NodeJS.Timeout }) | null;
  pendingGeneratedFill: { onResult: (filled: boolean) => void; timer: NodeJS.Timeout } | null;
  form: { origin: string; hasPassword: boolean } | null;
  /** How far the user has filled (or refused to fill) the form of the current document. */
  filled: 'none' | 'username' | 'all';
}

/**
 * Follows the logins of every page (and OAuth popups): asks to save a submitted one and fills a
 * saved one when the user says so. Pages only report; they never get a password unless the user
 * picks it for that origin (or same HTTPS eTLD+1 subdomain).
 */
export class PasswordManager {
  private pages = new Map<string, PageLogins>();
  private matchCache = new Map<string, ReadonlyArray<Readonly<PasswordAccountOption>>>();

  constructor(
    private store: PasswordStore,
    private callbacks: {
      isSavingEnabled: () => boolean;
      onOffersChanged: () => void;
      onToast: (message: string) => void;
      getLanguage?: () => UiLanguage;
    }
  ) {
    this.store.onEntriesChanged(() => this.matchCache.clear());
  }

  attach(tabId: string, wc: WebContents, ownerTabId?: string): void {
    const page: PageLogins = {
      tabId,
      ownerTabId: ownerTabId ?? tabId,
      wc,
      pending: null,
      saveOffer: null,
      pendingGeneratedFill: null,
      form: null,
      filled: 'none',
    };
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

    listen(PAGE_IPC.FILL_GENERATED_RESULT, (_origin, filled) => {
      this.resolveGeneratedFill(page, filled === true);
    });

    wc.on('did-navigate', () => {
      page.form = null;
      page.filled = 'none';
      this.resolveGeneratedFill(page, false);
      if (page.pending) page.pending.leftPage = true;
      if (page.saveOffer && Date.now() - page.saveOffer.at > SAVE_OFFER_MS) this.dropSaveOffer(page);
      this.callbacks.onOffersChanged();
    });
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) wc.send(PAGE_IPC.CHECK_FORM);
    });
    wc.once('destroyed', () => {
      this.resolveGeneratedFill(page, false);
      // OAuth popups often close right after sign-in: hand off their offer or pending login to the opener tab
      const owner = page.ownerTabId !== page.tabId ? this.pages.get(page.ownerTabId) : undefined;
      if (owner && !owner.saveOffer) {
        if (page.saveOffer) {
          const { id, kind, at, origin, username, password } = page.saveOffer;
          this.dropSaveOffer(page);
          const remainingMs = Math.max(0, SAVE_OFFER_TTL_MS - (Date.now() - at));
          this.armSaveOffer(owner, { id, kind, at, origin, username, password }, remainingMs);
        } else if (page.pending) {
          this.dropPending(owner);
          owner.pending = page.pending;
          page.pending = null;
          void this.offerToSave(owner);
        }
      }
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

  private armSaveOffer(
    page: PageLogins,
    data: Omit<NonNullable<PageLogins['saveOffer']>, 'timer'>,
    ttlMs = SAVE_OFFER_TTL_MS
  ): void {
    this.dropSaveOffer(page);
    const timer = setTimeout(() => {
      if (page.saveOffer?.id !== data.id) return;
      this.dropSaveOffer(page);
      this.callbacks.onOffersChanged();
    }, Math.max(0, ttlMs));
    timer.unref();
    page.saveOffer = { ...data, timer };
  }

  private resolveGeneratedFill(page: PageLogins, filled: boolean): void {
    const pending = page.pendingGeneratedFill;
    if (!pending) return;
    clearTimeout(pending.timer);
    page.pendingGeneratedFill = null;
    pending.onResult(filled);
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

    this.armSaveOffer(page, {
      id: createId('offer'),
      kind: known ? 'update' : 'save',
      at: Date.now(),
      origin,
      username,
      password,
    });
    this.callbacks.onOffersChanged();
  }

  /** Exact origin matches first, then HTTPS same-eTLD+1 subdomain matches (clearly tagged). */
  private matchingAccounts(pageOrigin: string): PasswordAccountOption[] {
    if (!this.store.ensureLoaded()) return [];
    const cached = this.matchCache.get(pageOrigin);
    if (cached) {
      // Refresh LRU order and return a fresh copy so callers cannot mutate the cache
      this.matchCache.delete(pageOrigin);
      this.matchCache.set(pageOrigin, cached);
      return cached.map((entry) => ({ ...entry }));
    }
    const exact: PasswordAccountOption[] = [];
    const sub: PasswordAccountOption[] = [];
    for (const entry of this.store.list()) {
      const match = matchOriginKind(entry.origin, pageOrigin);
      if (match === 'exact') {
        exact.push({ id: entry.id, username: entry.username, origin: entry.origin });
      } else if (match === 'subdomain') {
        sub.push({ id: entry.id, username: entry.username, origin: entry.origin, isSubdomain: true });
      }
    }
    const combined: ReadonlyArray<Readonly<PasswordAccountOption>> = [...exact, ...sub];
    if (this.matchCache.size >= MAX_MATCH_CACHE_ORIGINS) {
      const oldest = this.matchCache.keys().next().value;
      if (oldest !== undefined) this.matchCache.delete(oldest);
    }
    this.matchCache.set(pageOrigin, combined);
    return combined.map((entry) => ({ ...entry }));
  }

  /** What to ask above the pages on screen. Never contains a password. */
  getOffers(visibleTabIds: ReadonlySet<string>): PasswordOffer[] {
    const offers: PasswordOffer[] = [];
    for (const page of this.pages.values()) {
      if (!visibleTabIds.has(page.ownerTabId)) continue;
      const { tabId, saveOffer, form, filled } = page;
      if (saveOffer) {
        const { id, kind, origin, username } = saveOffer;
        offers.push({ id, tabId, kind, site: siteName(origin), accounts: [{ id: '', username }] });
      } else if (form && (filled === 'none' || (filled === 'username' && form.hasPassword))) {
        const accounts = this.matchingAccounts(form.origin);
        if (accounts.length > 0) {
          offers.push({ id: fillOfferId(tabId), tabId, kind: 'fill', site: siteName(form.origin), accounts });
        }
      }
    }
    return offers;
  }

  /** Brings back the fill offer for a tab if it has matching saved logins. */
  reopenFillOffer(tabId: string): boolean {
    const page = this.pages.get(tabId);
    const origin = this.currentOrigin(tabId);
    if (!page || !origin) return false;
    const accounts = this.matchingAccounts(origin);
    if (accounts.length === 0) return false;
    page.filled = 'none';
    if (!page.form) {
      page.form = { origin, hasPassword: true };
    }
    this.callbacks.onOffersChanged();
    return true;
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
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      if (!ok) this.callbacks.onToast(t(lang, 'pw.saveOfferFailed'));
      else if (answer === 'save') this.callbacks.onToast(t(lang, 'pw.savedToast'));
    }
    this.callbacks.onOffersChanged();
  }

  /** Logins that may be filled into the page now open in this tab or popup. */
  getAccounts(tabId: string): PasswordAccountOption[] {
    const origin = this.currentOrigin(tabId);
    return origin ? this.matchingAccounts(origin) : [];
  }

  private currentOrigin(tabId: string): string | null {
    const wc = this.pages.get(tabId)?.wc;
    return wc && !wc.isDestroyed() ? toLoginOrigin(wc.mainFrame.origin) : null;
  }

  /** Only ever called for a click of the user. Resolves true when the login was sent to the page. */
  async fill(tabId: string, entryId: string): Promise<boolean> {
    const page = this.pages.get(tabId);
    const entry = this.store.list().find((e) => e.id === entryId);
    const targetOrigin = this.currentOrigin(tabId);
    if (!page || !entry || !targetOrigin || !matchOriginKind(entry.origin, targetOrigin)) return false;
    const password = await this.store.reveal(entryId);
    if (password === null) {
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      this.callbacks.onToast(t(lang, 'pw.decryptFailedToast'));
      return false;
    }
    // The page may have changed while decrypting; the preload checks targetOrigin once more
    if (this.pages.get(tabId) !== page || this.currentOrigin(tabId) !== targetOrigin) return false;
    page.wc.send(PAGE_IPC.FILL, { origin: targetOrigin, username: entry.username, password });
    page.filled = page.form && !page.form.hasPassword ? 'username' : 'all';
    this.callbacks.onOffersChanged();
    return true;
  }

  /** Fills a freshly generated password into the page's new-password or active password input. */
  fillGenerated(tabId: string, password: string, onResult?: (filled: boolean) => void): boolean {
    const page = this.pages.get(tabId);
    const targetOrigin = this.currentOrigin(tabId);
    if (!page || !targetOrigin || !password) return false;
    this.resolveGeneratedFill(page, false);
    if (onResult) {
      const timer = setTimeout(() => this.resolveGeneratedFill(page, false), 500);
      timer.unref();
      page.pendingGeneratedFill = { onResult, timer };
    }
    page.wc.send(PAGE_IPC.FILL_GENERATED, { origin: targetOrigin, password });
    return true;
  }
}

const fillOfferId = (tabId: string) => `fill-${tabId}`;

/** Host for the UI; an unencrypted site keeps its `http://` so that it stands out. */
function siteName(origin: string): string {
  return origin.replace(/^https:\/\//, '');
}
