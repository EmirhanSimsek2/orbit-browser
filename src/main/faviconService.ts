import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ClientRequest, ClientRequestConstructorOptions } from 'electron';
import { extractHostname, isPrivateHost, sanitizePageUrl } from './urlUtils';
import { writeFileAtomicSync } from './fileUtils';
import type { BookmarkItem } from '../shared/types';

export const MAX_FAVICON_CACHE_ENTRIES = 400;
export const MAX_FAVICON_DOWNLOAD_BYTES = 128 * 1024; // 128 KB max network read
export const MAX_FAVICON_DATA_URL_LEN = 8192;
export const NEGATIVE_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes for transient failures
export const MAX_STORED_FAVICONS = 500;
const FETCH_TIMEOUT_MS = 4000;
const MAX_CANDIDATES = 3;
const MAX_COMPACT_ICO_RAW_BYTES = 6000; // base64 ~8000 chars + prefix <= 8192
const STORE_SAVE_DEBOUNCE_MS = 5000;

export interface FaviconFetchResponse {
  ok: boolean;
  headers?: { get: (name: string) => string | null };
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export type FaviconFetcher = (url: string, signal: AbortSignal) => Promise<FaviconFetchResponse>;

/** A page on a public host must not make the main process send requests into the local network. */
export function isFaviconUrlAllowed(pageUrl: string, iconUrl: string): boolean {
  const iconHost = sanitizePageUrl(iconUrl) && extractHostname(iconUrl);
  if (!iconHost) return false;
  if (!isPrivateHost(iconHost)) return true;
  const pageHost = sanitizePageUrl(pageUrl) && extractHostname(pageUrl);
  return Boolean(pageHost && isPrivateHost(pageHost));
}

function isSameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * Fetches icons for one page through `net.request`, because Electron's `fetch` cannot inspect
 * redirects. Cookies go only to the page's own origin.
 */
export function createFaviconFetcher(
  pageUrl: string,
  openRequest: (options: ClientRequestConstructorOptions) => ClientRequest
): FaviconFetcher {
  const fetchIcon = (
    url: string,
    signal: AbortSignal,
    credentials: 'include' | 'omit'
  ): Promise<FaviconFetchResponse> =>
    new Promise((resolve, reject) => {
      if (signal.aborted || !isFaviconUrlAllowed(pageUrl, url)) {
        reject(new Error('Icon request refused'));
        return;
      }
      const request = openRequest({ url, credentials, redirect: 'manual' });
      const abort = () => {
        reject(new Error('Icon request aborted'));
        request.abort();
      };
      // Not removed on the request's 'close': that comes before the response, not after it
      signal.addEventListener('abort', abort, { once: true });
      request.on('error', reject);
      request.on('redirect', (_status, _method, target) => {
        if (!isFaviconUrlAllowed(pageUrl, target)) {
          abort();
        } else if (credentials === 'include' && !isSameOrigin(pageUrl, target)) {
          // A request keeps its credentials mode, so go on with a new one that sends none
          resolve(fetchIcon(target, signal, 'omit'));
          request.abort();
        } else {
          request.followRedirect();
        }
      });
      request.on('response', (response) => {
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          headers: {
            get: (name) => {
              const value = response.headers[name.toLowerCase()];
              return (Array.isArray(value) ? value[0] : value) ?? null;
            },
          },
          body: Readable.toWeb(response as unknown as Readable) as unknown as ReadableStream<Uint8Array>,
        });
      });
      request.end();
    });
  return (url, signal) => fetchIcon(url, signal, isSameOrigin(pageUrl, url) ? 'include' : 'omit');
}

export interface NativeImageLike {
  isEmpty: () => boolean;
  getSize: () => { width: number; height: number };
  resize: (opts: { width: number; height: number; quality?: 'good' | 'better' | 'best' }) => {
    toPNG: () => Buffer;
  };
  toPNG: () => Buffer;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_INLINE_RASTER_RE =
  /^data:image\/(png|jpeg|webp|x-icon|vnd\.microsoft\.icon|gif|bmp);base64,/i;

/**
 * Only allow small base64 raster data URLs (never SVG or oversized payloads).
 */
export function isSafeInlineRasterDataUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length <= MAX_FAVICON_DATA_URL_LEN && SAFE_INLINE_RASTER_RE.test(trimmed);
}

/**
 * Fast pre-filter to reject obvious non-image MIME types before reading body.
 * Final acceptance always depends on magic-byte inspection (`detectRasterMimeFromMagic`).
 */
export function isAcceptableFaviconContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (!mime) return true;
  if (mime === 'image/svg+xml') return false;
  if (mime.startsWith('image/')) return true;
  return mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

/**
 * Detect raster image MIME strictly from file magic bytes (never trusts Content-Type).
 * Returns null for SVG, HTML, JS, XML, or unknown payloads.
 */
export function detectRasterMimeFromMagic(buf: Buffer): string | null {
  if (!buf || buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a or GIF89a
  if (buf.length >= 6) {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return 'image/gif';
    }
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // ICO: 00 00 01 00 + count >= 1 + at least 1 16-byte directory entry
  if (
    buf.length >= 22 &&
    buf[0] === 0x00 &&
    buf[1] === 0x00 &&
    buf[2] === 0x01 &&
    buf[3] === 0x00 &&
    buf.readUInt16LE(4) >= 1
  ) {
    return 'image/x-icon';
  }
  // BMP: 42 4D ("BM")
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }

  return null;
}

interface IcoEntry {
  width: number;
  height: number;
  size: number;
  offset: number;
  rawEntry: Buffer;
}

function parseIcoEntries(buf: Buffer): IcoEntry[] {
  if (
    buf.length < 22 ||
    buf[0] !== 0x00 ||
    buf[1] !== 0x00 ||
    buf[2] !== 0x01 ||
    buf[3] !== 0x00
  ) {
    return [];
  }
  const rawCount = buf.readUInt16LE(4);
  if (rawCount < 1) return [];
  const count = Math.min(rawCount, 64);
  const dirEnd = 6 + rawCount * 16;
  if (dirEnd > buf.length) return [];

  const entries: IcoEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entryOff = 6 + i * 16;
    const width = buf[entryOff] === 0 ? 256 : buf[entryOff];
    const height = buf[entryOff + 1] === 0 ? 256 : buf[entryOff + 1];
    const size = buf.readUInt32LE(entryOff + 8);
    const offset = buf.readUInt32LE(entryOff + 12);
    if (size === 0 || offset < dirEnd || offset + size > buf.length) continue;
    entries.push({
      width,
      height,
      size,
      offset,
      rawEntry: buf.subarray(entryOff, entryOff + 16),
    });
  }
  return entries;
}

/**
 * Extract the best embedded PNG image from an ICO container (smallest >= 32px, else largest PNG).
 */
export function extractBestPngFromIco(buf: Buffer): Buffer | null {
  const pngEntries = parseIcoEntries(buf).filter(
    (e) => e.size >= 8 && buf.subarray(e.offset, e.offset + 8).equals(PNG_MAGIC)
  );
  if (pngEntries.length === 0) return null;

  const atLeast32 = pngEntries
    .filter((e) => Math.max(e.width, e.height) >= 32)
    .sort((a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height));
  const best =
    atLeast32[0] ??
    [...pngEntries].sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height))[0];

  return Buffer.from(buf.subarray(best.offset, best.offset + best.size));
}

/**
 * Re-wrap the best BMP/non-PNG entry from a multi-entry ICO into a compact 1-entry ICO
 * whose total byte length is <= maxRawBytes.
 */
export function extractCompactSingleEntryIco(
  buf: Buffer,
  maxRawBytes = MAX_COMPACT_ICO_RAW_BYTES
): Buffer | null {
  const fitting = parseIcoEntries(buf).filter((e) => 22 + e.size <= maxRawBytes);
  if (fitting.length === 0) return null;

  const score = (e: IcoEntry): number => {
    const dim = Math.max(e.width, e.height);
    if (dim === 32) return 300;
    if (dim === 16) return 200;
    return dim;
  };
  fitting.sort((a, b) => score(b) - score(a));
  const best = fitting[0];

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);

  const dirEntry = Buffer.from(best.rawEntry);
  dirEntry.writeUInt32LE(best.size, 8);
  dirEntry.writeUInt32LE(22, 12);

  return Buffer.concat([header, dirEntry, buf.subarray(best.offset, best.offset + best.size)]);
}

/**
 * Read a fetch response body strictly bounded to `maxBytes`.
 * Cancels the stream and returns null immediately if size exceeds the limit.
 */
export async function readStreamWithByteLimit(
  response: Pick<FaviconFetchResponse, 'body' | 'arrayBuffer' | 'headers'>,
  maxBytes: number
): Promise<Buffer | null> {
  const contentLengthRaw = response.headers?.get('content-length');
  if (contentLengthRaw) {
    const declared = Number(contentLengthRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (response.body) {
        await response.body.cancel().catch(() => {});
      }
      return null;
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks, total);
    } catch {
      await reader.cancel().catch(() => {});
      return null;
    }
  }

  if (typeof response.arrayBuffer === 'function') {
    try {
      const ab = await response.arrayBuffer();
      if (ab.byteLength > maxBytes) return null;
      return Buffer.from(ab);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Validate raw favicon bytes by magic signature, extract PNG from ICO containers when possible,
 * downscale via nativeImage to <= 32x32 PNG (or 16x16), and fall back to bounded raw raster data URL
 * for formats Electron's nativeImage cannot decode (BMP-only ICO, GIF, WebP, BMP).
 * Always rejects SVG, HTML, and non-raster payloads regardless of Content-Type.
 */
export function encodeFaviconBufferWithNativeImage(
  buf: Buffer,
  createFromBuffer: (b: Buffer) => NativeImageLike
): string | null {
  if (!buf || buf.byteLength === 0) return null;
  const detectedMime = detectRasterMimeFromMagic(buf);
  if (!detectedMime) return null;

  const tryNativeEncode = (imgBuf: Buffer): string | null => {
    try {
      const img = createFromBuffer(imgBuf);
      if (img.isEmpty()) return null;
      const { width, height } = img.getSize();
      const png32 =
        width > 32 || height > 32
          ? img.resize({ width: 32, height: 32, quality: 'good' }).toPNG()
          : img.toPNG();
      const url32 = `data:image/png;base64,${png32.toString('base64')}`;
      if (url32.length <= MAX_FAVICON_DATA_URL_LEN) return url32;

      const png16 = img.resize({ width: 16, height: 16, quality: 'good' }).toPNG();
      const url16 = `data:image/png;base64,${png16.toString('base64')}`;
      return url16.length <= MAX_FAVICON_DATA_URL_LEN ? url16 : null;
    } catch {
      return null;
    }
  };

  if (detectedMime === 'image/x-icon') {
    const embeddedPng = extractBestPngFromIco(buf);
    if (embeddedPng) {
      const encoded = tryNativeEncode(embeddedPng);
      if (encoded) return encoded;
    }
    const rawUrl = `data:image/x-icon;base64,${buf.toString('base64')}`;
    if (rawUrl.length <= MAX_FAVICON_DATA_URL_LEN) return rawUrl;

    const compact = extractCompactSingleEntryIco(buf, MAX_COMPACT_ICO_RAW_BYTES);
    if (compact) {
      const compactUrl = `data:image/x-icon;base64,${compact.toString('base64')}`;
      if (compactUrl.length <= MAX_FAVICON_DATA_URL_LEN) return compactUrl;
    }
    return null;
  }

  if (detectedMime === 'image/png' || detectedMime === 'image/jpeg') {
    const encoded = tryNativeEncode(buf);
    if (encoded) return encoded;
  }

  const rawUrl = `data:${detectedMime};base64,${buf.toString('base64')}`;
  return rawUrl.length <= MAX_FAVICON_DATA_URL_LEN ? rawUrl : null;
}

interface CacheEntry {
  value: string | null;
  expiresAt?: number;
}

/**
 * Partition-scoped LRU cache and deduplicated fetcher for isolated favicon proxying.
 * Negative results (`null`) expire after `negativeTtlMs` so transient network errors recover.
 */
export class FaviconCache {
  private readonly maxEntries: number;
  private readonly negativeTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<string | null>>();

  constructor(
    maxEntries = MAX_FAVICON_CACHE_ENTRIES,
    negativeTtlMs = NEGATIVE_CACHE_TTL_MS,
    now: () => number = () => Date.now()
  ) {
    this.maxEntries = Math.max(1, maxEntries);
    this.negativeTtlMs = Math.max(0, negativeTtlMs);
    this.now = now;
  }

  private makeKey(partition: string, url: string): string {
    return `${partition}|${url}`;
  }

  get size(): number {
    return this.cache.size;
  }

  get(partition: string, url: string): string | null | undefined {
    const key = this.makeKey(partition, url);
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && this.now() >= entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    // Refresh LRU position
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  set(partition: string, url: string, value: string | null): void {
    const key = this.makeKey(partition, url);
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    const entry: CacheEntry =
      value === null ? { value: null, expiresAt: this.now() + this.negativeTtlMs } : { value };
    this.cache.set(key, entry);
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  clearPartition(partition: string): void {
    const prefix = `${partition}|`;
    for (const key of Array.from(this.cache.keys())) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  clearAll(): void {
    this.cache.clear();
    this.inFlight.clear();
  }

  async resolveFavicon(
    partition: string,
    candidates: ReadonlyArray<string>,
    fetcher: FaviconFetcher,
    encodeBufferToPngDataUrl: (buf: Buffer) => string | null
  ): Promise<string | null> {
    const limited = candidates.slice(0, MAX_CANDIDATES);

    for (const rawCandidate of limited) {
      if (typeof rawCandidate !== 'string') continue;
      const trimmed = rawCandidate.trim();
      if (!trimmed) continue;

      if (trimmed.toLowerCase().startsWith('data:')) {
        if (isSafeInlineRasterDataUrl(trimmed)) {
          return trimmed;
        }
        continue;
      }

      const safeUrl = sanitizePageUrl(trimmed);
      if (!safeUrl) continue;

      const cached = this.get(partition, safeUrl);
      if (cached !== undefined) {
        if (cached !== null) return cached;
        continue;
      }

      const key = this.makeKey(partition, safeUrl);
      let pending = this.inFlight.get(key);
      if (!pending) {
        pending = (async () => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
          try {
            const res = await fetcher(safeUrl, controller.signal);
            if (!res.ok) {
              this.set(partition, safeUrl, null);
              return null;
            }
            const contentType = res.headers?.get('content-type') ?? null;
            if (!isAcceptableFaviconContentType(contentType)) {
              this.set(partition, safeUrl, null);
              return null;
            }
            const buf = await readStreamWithByteLimit(res, MAX_FAVICON_DOWNLOAD_BYTES);
            if (!buf || buf.byteLength === 0) {
              this.set(partition, safeUrl, null);
              return null;
            }
            const encoded = encodeBufferToPngDataUrl(buf);
            const result =
              encoded && encoded.length <= MAX_FAVICON_DATA_URL_LEN ? encoded : null;
            this.set(partition, safeUrl, result);
            return result;
          } catch {
            this.set(partition, safeUrl, null);
            return null;
          } finally {
            clearTimeout(timeout);
            controller.abort(); // stops a download whose body was refused
            this.inFlight.delete(key);
          }
        })();
        this.inFlight.set(key, pending);
      }

      const resolved = await pending;
      if (resolved) return resolved;
    }

    return null;
  }
}

interface StoredFaviconEntry {
  dataUrl: string;
  updatedAt: number;
}

/**
 * Host-deduplicated persistent favicon store (`favicons.json`).
 * Stores at most one safe raster data URL per `(scope, host)` pair instead of duplicating
 * base64 blobs inside every history, tab, or bookmark entry.
 */
export class FaviconStore {
  readonly filePath: string;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, StoredFaviconEntry>();
  private readonly hostIndex = new Map<string, string>();
  private _version = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;

  constructor(dataDir: string, maxEntries = MAX_STORED_FAVICONS) {
    this.filePath = path.join(dataDir, 'favicons.json');
    this.maxEntries = Math.max(1, maxEntries);
    this.load();
  }

  private makeKey(scope: string, host: string): string {
    return `${scope}|${host.trim().toLowerCase()}`;
  }

  get size(): number {
    return this.entries.size;
  }

  get version(): number {
    return this._version;
  }

  private rebuildHostIndex(): void {
    this.hostIndex.clear();
    const bestUpdatedAt = new Map<string, number>();
    const hasShared = new Set<string>();
    for (const [key, entry] of this.entries) {
      const sep = key.indexOf('|');
      if (sep <= 0) continue;
      const scope = key.slice(0, sep);
      const host = key.slice(sep + 1);
      if (scope === 'shared') {
        this.hostIndex.set(host, entry.dataUrl);
        hasShared.add(host);
      } else if (!hasShared.has(host)) {
        const prevTs = bestUpdatedAt.get(host) ?? -1;
        if (entry.updatedAt >= prevTs) {
          this.hostIndex.set(host, entry.dataUrl);
          bestUpdatedAt.set(host, entry.updatedAt);
        }
      }
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const rawText = fs.readFileSync(this.filePath, 'utf-8');
      if (!rawText.trim()) return;
      const raw = JSON.parse(rawText);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;

      const loaded: Array<[string, StoredFaviconEntry]> = [];
      for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
        if (!key.includes('|') || !val || typeof val !== 'object') continue;
        const o = val as Partial<StoredFaviconEntry>;
        if (typeof o.dataUrl !== 'string' || !isSafeInlineRasterDataUrl(o.dataUrl)) continue;
        const updatedAt =
          typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? o.updatedAt : Date.now();
        loaded.push([key, { dataUrl: o.dataUrl, updatedAt }]);
      }

      loaded.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      for (const [key, entry] of loaded.slice(0, this.maxEntries)) {
        this.entries.set(key, entry);
      }
      if (this.entries.size > 0) {
        this.rebuildHostIndex();
        this._version++;
      }
    } catch {
      // non-fatal: start fresh without blocking startup
    }
  }

  get(scope: string, host: string | null): string | undefined {
    if (!scope || !host) return undefined;
    return this.entries.get(this.makeKey(scope, host))?.dataUrl;
  }

  /**
   * O(1) favicon lookup with strict workspace isolation:
   * - Persistent/isolated scope (`preferredScope !== null`): checks exact scope, then `'shared'` ONLY
   *   (never shares favicons across separate isolated workspaces).
   * - Ephemeral scope (`preferredScope === null`): checks `'shared'`, then any persistent host entry
   *   via the secondary `hostIndex`.
   */
  getForHost(preferredScope: string | null, host: string | null): string | undefined {
    if (!host) return undefined;
    const normHost = host.trim().toLowerCase();
    if (preferredScope !== null) {
      const exact = this.entries.get(`${preferredScope}|${normHost}`)?.dataUrl;
      if (exact) return exact;
      if (preferredScope !== 'shared') {
        return this.entries.get(`shared|${normHost}`)?.dataUrl;
      }
      return undefined;
    }
    return this.entries.get(`shared|${normHost}`)?.dataUrl ?? this.hostIndex.get(normHost);
  }

  set(scope: string, host: string, dataUrl: string): void {
    const normHost = host.trim().toLowerCase();
    if (!scope || !normHost || !isSafeInlineRasterDataUrl(dataUrl)) return;

    const key = this.makeKey(scope, normHost);
    const existing = this.entries.get(key);
    if (existing && existing.dataUrl === dataUrl) {
      return;
    }

    this.entries.set(key, { dataUrl, updatedAt: Date.now() });
    const rebuilt = this.enforceLimit();
    if (!rebuilt && (scope === 'shared' || !this.entries.has(`shared|${normHost}`))) {
      this.hostIndex.set(normHost, dataUrl);
    }
    this._version++;
    this.dirty = true;
    this.scheduleSave();
  }

  private enforceLimit(): boolean {
    if (this.entries.size <= this.maxEntries) return false;
    const sorted = Array.from(this.entries.entries()).sort(
      (a, b) => b[1].updatedAt - a[1].updatedAt
    );
    this.entries.clear();
    for (const [k, v] of sorted.slice(0, this.maxEntries)) {
      this.entries.set(k, v);
    }
    this.rebuildHostIndex();
    return true;
  }

  clearScope(scope: string): void {
    const prefix = `${scope}|`;
    let changed = false;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.rebuildHostIndex();
      this._version++;
      this.dirty = true;
      this.saveImmediate();
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveImmediate();
    }, STORE_SAVE_DEBOUNCE_MS);
  }

  saveImmediate(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const obj: Record<string, StoredFaviconEntry> = {};
      for (const [k, v] of this.entries) {
        obj[k] = v;
      }
      writeFileAtomicSync(this.filePath, JSON.stringify(obj));
      this.dirty = false;
    } catch {
      // non-fatal
    }
  }

  dispose(): void {
    this.saveImmediate();
  }
}

/**
 * Memoizes hydrated bookmarks for `getState()` / `getSuggestions()` so rapid 16 ms broadcasts
 * reuse the cached array unless bookmarks, scope, or FaviconStore version changed.
 */
export class BookmarkHydrationCache {
  private lastBookmarksRef: BookmarkItem[] | null = null;
  private lastBookmarksVersion = -1;
  private lastFaviconVersion = -1;
  private lastScope: string | null | undefined = undefined;
  private cached: BookmarkItem[] = [];

  getHydrated(
    bookmarks: BookmarkItem[],
    bookmarksVersion: number,
    scope: string | null,
    faviconStore: FaviconStore
  ): BookmarkItem[] {
    const favVersion = faviconStore.version;
    if (
      this.lastBookmarksRef === bookmarks &&
      this.lastBookmarksVersion === bookmarksVersion &&
      this.lastFaviconVersion === favVersion &&
      this.lastScope === scope
    ) {
      return this.cached;
    }

    this.cached = bookmarks.map((b) => {
      if (b.favicon && isSafeInlineRasterDataUrl(b.favicon)) return b;
      const host = extractHostname(b.url);
      const fav = faviconStore.getForHost(scope, host);
      return fav ? { ...b, favicon: fav } : b;
    });
    this.lastBookmarksRef = bookmarks;
    this.lastBookmarksVersion = bookmarksVersion;
    this.lastFaviconVersion = favVersion;
    this.lastScope = scope;
    return this.cached;
  }
}
