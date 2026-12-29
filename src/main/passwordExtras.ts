import crypto from 'node:crypto';
import { net } from 'electron';
import { getDomain } from 'tldts-experimental';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type {
  PasswordGenerateOptions,
  PasswordHealthIssue,
  PasswordHealthReport,
  TotpCodeResult,
  UiLanguage,
} from '../shared/types';
import { toLoginOrigin } from './passwordStore';

export const MAX_NOTE_LENGTH = 500;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;
export const MAX_ENCRYPTED_BACKUP_BYTES = 16 * 1024 * 1024;

// --- eTLD+1 domain matching ---

/**
 * Returns the registrable domain (eTLD+1) for an HTTPS origin, or null for HTTP, IPs,
 * localhost, or public suffixes. Subdomain matching is strictly HTTPS-only.
 */
export function getHttpsRegistrableDomain(origin: string): string | null {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return null;
    // Include PSL private suffixes (e.g. github.io, vercel.app, pages.dev) so separate tenants never share logins
    return getDomain(parsed.hostname, { allowPrivateDomains: true }) || null;
  } catch {
    return null;
  }
}

export type OriginMatchKind = 'exact' | 'subdomain';

/**
 * Matches a stored login origin against the page's current origin.
 * Exact match always wins; cross-subdomain match requires both to be HTTPS on the same eTLD+1.
 */
export function matchOriginKind(entryOrigin: string, pageOrigin: string): OriginMatchKind | null {
  if (!entryOrigin || !pageOrigin) return null;
  if (entryOrigin === pageOrigin) return 'exact';
  const entryDomain = getHttpsRegistrableDomain(entryOrigin);
  if (!entryDomain) return null;
  const pageDomain = getHttpsRegistrableDomain(pageOrigin);
  return pageDomain && entryDomain === pageDomain ? 'subdomain' : null;
}

// --- CSPRNG Password Generator ---

const LOWER_CHARS = 'abcdefghijklmnopqrstuvwxyz';
const UPPER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGIT_CHARS = '0123456789';
const SYMBOL_CHARS = '!@#$%^&*-_=+?';

/** Generates a cryptographically strong password using Node's `crypto.randomInt`. */
export function generateStrongPassword(options?: PasswordGenerateOptions): string {
  const length = Math.max(8, Math.min(64, Math.round(options?.length ?? 20)));
  const sets: string[] = [];
  if (options?.lowercase ?? true) sets.push(LOWER_CHARS);
  if (options?.uppercase ?? true) sets.push(UPPER_CHARS);
  if (options?.digits ?? true) sets.push(DIGIT_CHARS);
  if (options?.symbols ?? true) sets.push(SYMBOL_CHARS);
  if (sets.length === 0) sets.push(LOWER_CHARS, DIGIT_CHARS);

  const pool = sets.join('');
  const chars: string[] = [];
  // Guarantee at least one character from every selected class
  for (const set of sets) {
    if (chars.length < length) chars.push(set[crypto.randomInt(set.length)]);
  }
  while (chars.length < length) {
    chars.push(pool[crypto.randomInt(pool.length)]);
  }
  // Fisher-Yates shuffle with unbiased CSPRNG
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

// --- RFC 6238 TOTP (2FA) ---

interface TotpConfig {
  secretBase32: string;
  key: Buffer;
  algorithm: 'sha1' | 'sha256' | 'sha512';
  digits: 6 | 8;
  period: number;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32(input: string): Buffer | null {
  const cleaned = input.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
  if (!cleaned || /[^A-Z2-7]/.test(cleaned)) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  if (bytes.length < 8 || bytes.length > 128) return null;
  return Buffer.from(bytes);
}

function parseTotpConfig(raw: string): TotpConfig | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let secretRaw = trimmed;
  let algorithm: TotpConfig['algorithm'] = 'sha1';
  let digits: TotpConfig['digits'] = 6;
  let period = 30;

  if (/^otpauth:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.hostname.toLowerCase() !== 'totp') return null;
      secretRaw = url.searchParams.get('secret') ?? '';
      const algo = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
      if (algo === 'SHA1') algorithm = 'sha1';
      else if (algo === 'SHA256') algorithm = 'sha256';
      else if (algo === 'SHA512') algorithm = 'sha512';
      else return null;
      const d = Number(url.searchParams.get('digits') ?? '6');
      if (d === 6 || d === 8) digits = d;
      else return null;
      const p = Number(url.searchParams.get('period') ?? '30');
      if (Number.isInteger(p) && p >= 15 && p <= 120) period = p;
      else return null;
    } catch {
      return null;
    }
  }

  const key = decodeBase32(secretRaw);
  if (!key) return null;
  const secretBase32 = secretRaw.toUpperCase().replace(/[\s-]+/g, '').replace(/=+$/, '');
  return { secretBase32, key, algorithm, digits, period };
}

/**
 * Normalizes a TOTP secret or `otpauth://totp/...` URI for encrypted storage, or returns null if invalid.
 */
export function normalizeTotpInput(raw: string): string | null {
  const cfg = parseTotpConfig(raw);
  if (!cfg) return null;
  if (cfg.algorithm === 'sha1' && cfg.digits === 6 && cfg.period === 30) {
    return cfg.secretBase32;
  }
  const params = new URLSearchParams({
    secret: cfg.secretBase32,
    algorithm: cfg.algorithm.toUpperCase(),
    digits: String(cfg.digits),
    period: String(cfg.period),
  });
  return `otpauth://totp/?${params.toString()}`;
}

/** Computes the current RFC 6238 TOTP code and seconds remaining in the time step. */
export function generateTotpCode(secretOrUri: string, nowMs = Date.now()): TotpCodeResult | null {
  const cfg = parseTotpConfig(secretOrUri);
  if (!cfg) return null;
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = BigInt(Math.floor(epochSeconds / cfg.period));
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(counter, 0);
  const digest = crypto.createHmac(cfg.algorithm, cfg.key).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  const mod = 10 ** cfg.digits;
  const code = String(binary % mod).padStart(cfg.digits, '0');
  const elapsed = ((epochSeconds % cfg.period) + cfg.period) % cfg.period;
  const remainingSeconds = cfg.period - elapsed;
  return { code, remainingSeconds, period: cfg.period };
}

// --- CSV export ---

export interface ExportablePassword {
  origin: string;
  username: string;
  password: string;
  note?: string;
  totp?: string;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Serializes logins into a Chrome-compatible CSV (with optional `note` and `otpauth` columns). */
export function serializePasswordsCsv(entries: readonly ExportablePassword[]): string {
  const lines = ['name,url,username,password,note,otpauth'];
  for (const e of entries) {
    const name = e.origin.replace(/^https?:\/\//, '');
    const otpauth = e.totp
      ? e.totp.startsWith('otpauth://')
        ? e.totp
        : `otpauth://totp/?secret=${e.totp}`
      : '';
    lines.push(
      [name, e.origin, e.username, e.password, e.note ?? '', otpauth].map(escapeCsvCell).join(',')
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

// --- Passphrase-encrypted portable backup (AES-256-GCM + scrypt) ---

const BACKUP_FORMAT = 'orbit-passwords-encrypted';
const BACKUP_AAD = Buffer.from('orbit-passwords-v1', 'utf-8');
const SCRYPT_N = 32_768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const MAX_SCRYPT_WORKING_BYTES = 128 * 1024 * 1024;
const SCRYPT_MAXMEM = 160 * 1024 * 1024;
const MAX_ALLOWED_SCRYPT_N = 131_072;

interface EncryptedBackupEnvelope {
  format: typeof BACKUP_FORMAT;
  version: 1;
  kdf: 'scrypt';
  kdfParams: { N: number; r: number; p: number; salt: string };
  cipher: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

function deriveKey(passphrase: string, salt: Buffer, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, salt, 32, { N, r, p, maxmem: SCRYPT_MAXMEM }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function encryptPasswordBackup(
  entries: readonly ExportablePassword[],
  passphrase: string,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<string> {
  if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new Error(t(lang, 'pw.passphraseTooShort', { min: MIN_BACKUP_PASSPHRASE_LENGTH }));
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveKey(passphrase, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(BACKUP_AAD);
  const plaintext = Buffer.from(JSON.stringify({ version: 1, entries }), 'utf-8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope: EncryptedBackupEnvelope = {
    format: BACKUP_FORMAT,
    version: 1,
    kdf: 'scrypt',
    kdfParams: { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
  return JSON.stringify(envelope, null, 2);
}

export type DecryptBackupResult =
  | { ok: true; entries: ExportablePassword[] }
  | { ok: false; reason: 'invalid-format' | 'wrong-passphrase' };

export async function decryptPasswordBackup(
  rawJson: string,
  passphrase: string
): Promise<DecryptBackupResult> {
  let env: Partial<EncryptedBackupEnvelope> | null;
  try {
    env = JSON.parse(rawJson) as Partial<EncryptedBackupEnvelope> | null;
  } catch {
    return { ok: false, reason: 'invalid-format' };
  }
  if (
    !env ||
    env.format !== BACKUP_FORMAT ||
    env.version !== 1 ||
    env.kdf !== 'scrypt' ||
    env.cipher !== 'aes-256-gcm' ||
    !env.kdfParams ||
    typeof env.kdfParams.salt !== 'string' ||
    typeof env.iv !== 'string' ||
    typeof env.tag !== 'string' ||
    typeof env.ciphertext !== 'string'
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  const { N, r, p } = env.kdfParams;
  const isPowerOfTwo = (n: number) => Number.isInteger(n) && n >= 1024 && n <= MAX_ALLOWED_SCRYPT_N && (n & (n - 1)) === 0;
  if (
    !isPowerOfTwo(N) ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 4 ||
    128 * N * r > MAX_SCRYPT_WORKING_BYTES
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  const salt = Buffer.from(env.kdfParams.salt, 'base64');
  const iv = Buffer.from(env.iv, 'base64');
  const tag = Buffer.from(env.tag, 'base64');
  const ciphertext = Buffer.from(env.ciphertext, 'base64');
  if (salt.length < 8 || iv.length !== 12 || tag.length !== 16) {
    return { ok: false, reason: 'invalid-format' };
  }

  let key: Buffer;
  try {
    key = await deriveKey(passphrase, salt, N, r, p);
  } catch {
    return { ok: false, reason: 'invalid-format' };
  }

  let plaintext: string;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(BACKUP_AAD);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
  } catch {
    return { ok: false, reason: 'wrong-passphrase' };
  }

  try {
    const payload = JSON.parse(plaintext) as { version?: number; entries?: unknown[] } | null;
    if (payload?.version !== 1 || !Array.isArray(payload.entries)) {
      return { ok: false, reason: 'invalid-format' };
    }
    const entries: ExportablePassword[] = [];
    for (const raw of payload.entries) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const origin = typeof item.origin === 'string' ? toLoginOrigin(item.origin) : null;
      const username = typeof item.username === 'string' ? item.username.trim().slice(0, 320) : '';
      const password = typeof item.password === 'string' ? item.password : '';
      if (!origin || !password || password.length > 1024) continue;
      const note =
        typeof item.note === 'string' && item.note.trim()
          ? item.note.trim().slice(0, MAX_NOTE_LENGTH)
          : undefined;
      const totp =
        typeof item.totp === 'string' && item.totp.trim()
          ? normalizeTotpInput(item.totp) ?? undefined
          : undefined;
      entries.push({ origin, username, password, note, totp });
    }
    return { ok: true, entries };
  } catch {
    return { ok: false, reason: 'invalid-format' };
  }
}

// --- Local Password Health Audit + Opt-in HIBP k-Anonymity ---

const COMMON_WEAK_PASSWORDS = new Set([
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty',
  'qwerty123',
  'admin',
  'admin123',
  'letmein',
  'welcome',
  'iloveyou',
  'abc123',
  '111111',
  '000000',
  'sifre',
  'sifre123',
  'parola',
  'parola123',
]);

export function evaluatePasswordStrength(password: string): 'weak' | 'fair' | 'strong' {
  if (password.length < 10) return 'weak';
  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) return 'weak';
  if (/^(.)\1+$/.test(password)) return 'weak';
  if (/^\d+$/.test(password) && password.length < 14) return 'weak';

  let classes = 0;
  if (/[a-z]/.test(password)) classes++;
  if (/[A-Z]/.test(password)) classes++;
  if (/\d/.test(password)) classes++;
  if (/[^a-zA-Z0-9]/.test(password)) classes++;

  if (password.length < 12 && classes < 3) return 'weak';
  if (password.length >= 14 && classes >= 3) return 'strong';
  return 'fair';
}

export interface AuditInputEntry {
  id: string;
  origin: string;
  username: string;
  password: string;
}

export type HibpFetcher = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{ ok: boolean; text: () => Promise<string> }>;

/**
 * Checks unique password SHA-1 hashes against Have I Been Pwned k-anonymity API.
 * Only the first 5 hex characters of each SHA-1 hash ever leave this device.
 */
export async function checkHibpBreaches(
  passwords: readonly string[],
  fetcher: HibpFetcher = (url, init) => net.fetch(url, init)
): Promise<{ countsBySha1: Map<string, number>; failedPrefixes: number }> {
  const byPrefix = new Map<string, Set<string>>();
  for (const pw of passwords) {
    const sha1 = crypto.createHash('sha1').update(pw, 'utf-8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);
    let set = byPrefix.get(prefix);
    if (!set) {
      set = new Set();
      byPrefix.set(prefix, set);
    }
    set.add(suffix);
  }

  const countsBySha1 = new Map<string, number>();
  let failedPrefixes = 0;
  const prefixes = [...byPrefix.entries()];
  const concurrency = 4;
  let cursor = 0;

  const worker = async () => {
    while (cursor < prefixes.length) {
      const [prefix, suffixes] = prefixes[cursor++];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      timer.unref();
      try {
        const res = await fetcher(`https://api.pwnedpasswords.com/range/${prefix}`, {
          headers: { 'Add-Padding': 'true' },
          signal: ctrl.signal,
        });
        if (!res.ok) {
          failedPrefixes++;
          continue;
        }
        const body = await res.text();
        for (const line of body.split(/\r?\n/)) {
          const colon = line.indexOf(':');
          if (colon <= 0) continue;
          const suffix = line.slice(0, colon).trim().toUpperCase();
          if (!suffixes.has(suffix)) continue;
          const count = parseInt(line.slice(colon + 1).trim(), 10);
          if (Number.isFinite(count) && count > 0) {
            countsBySha1.set(`${prefix}${suffix}`, count);
          }
        }
      } catch {
        failedPrefixes++;
      } finally {
        clearTimeout(timer);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, prefixes.length) }, worker));
  return { countsBySha1, failedPrefixes };
}

/** Runs local weak & reused password detection, plus optional HIBP k-anonymity breach check. */
export async function auditPasswords(
  entries: readonly AuditInputEntry[],
  options?: { checkBreaches?: boolean; hibpFetcher?: HibpFetcher }
): Promise<PasswordHealthReport> {
  const hashCounts = new Map<string, number>();
  const sha256ById = new Map<string, string>();
  const sha1ById = new Map<string, string>();

  for (const entry of entries) {
    const h = crypto.createHash('sha256').update(entry.password, 'utf-8').digest('hex');
    sha256ById.set(entry.id, h);
    hashCounts.set(h, (hashCounts.get(h) ?? 0) + 1);
    if (options?.checkBreaches) {
      sha1ById.set(
        entry.id,
        crypto.createHash('sha1').update(entry.password, 'utf-8').digest('hex').toUpperCase()
      );
    }
  }

  let breachCounts = new Map<string, number>();
  let breachCheckFailed = false;
  if (options?.checkBreaches && entries.length > 0) {
    const res = await checkHibpBreaches(
      entries.map((e) => e.password),
      options.hibpFetcher
    );
    breachCounts = res.countsBySha1;
    breachCheckFailed = res.failedPrefixes > 0;
  }

  const issues: PasswordHealthIssue[] = [];
  let weakCount = 0;
  let reusedCount = 0;
  let breachedCount = 0;

  for (const entry of entries) {
    const weak = evaluatePasswordStrength(entry.password) === 'weak';
    const dupCount = hashCounts.get(sha256ById.get(entry.id)!) ?? 1;
    const reused = dupCount >= 2;
    const pwnedCount = options?.checkBreaches ? (breachCounts.get(sha1ById.get(entry.id)!) ?? 0) : undefined;
    const breached = (pwnedCount ?? 0) > 0;

    if (weak) weakCount++;
    if (reused) reusedCount++;
    if (breached) breachedCount++;

    if (weak || reused || breached) {
      issues.push({
        id: entry.id,
        origin: entry.origin,
        username: entry.username,
        weak,
        reusedCount: reused ? dupCount : 0,
        ...(options?.checkBreaches ? { pwnedCount } : {}),
      });
    }
  }

  return {
    total: entries.length,
    weakCount,
    reusedCount,
    breachedCount: options?.checkBreaches ? breachedCount : undefined,
    breachCheckFailed: options?.checkBreaches ? breachCheckFailed : undefined,
    checkedBreaches: Boolean(options?.checkBreaches),
    issues,
  };
}
