import fs from 'node:fs';
import { toLoginOrigin } from './passwordStore';
import { MAX_NOTE_LENGTH, normalizeTotpInput } from './passwordExtras';

/** Larger files are refused before reading; real password CSV exports stay far below this. */
export const MAX_PASSWORD_CSV_BYTES = 16 * 1024 * 1024;
export const MAX_IMPORT_USERNAME_LENGTH = 320;
export const MAX_IMPORT_PASSWORD_LENGTH = 1024;

export interface ImportedPassword {
  origin: string;
  username: string;
  password: string;
  note?: string;
  totp?: string;
}

export interface ParsedPasswordsResult {
  /** Valid, deduplicated entries ready to import. */
  items: ImportedPassword[];
  /** True when the file's header matches a known browser/password-manager CSV layout. */
  recognizedFormat: boolean;
  /** Rows skipped due to unsupported URL (e.g. android://, public http://), empty password, non-login type, or length limits. */
  invalid: number;
  /** Duplicate (origin, username) entries dropped within the same file. */
  duplicates: number;
}

export interface ReadPasswordCsvResult extends ParsedPasswordsResult {
  tooLarge: boolean;
}

const URL_ALIASES = [
  'url',
  'loginuri',
  'origin',
  'website',
  'webaddress',
  'site',
  'uri',
  'hostname',
  'link',
  'weburl',
  'domain',
  'formactionorigin',
] as const;

const USERNAME_ALIASES = [
  'username',
  'loginusername',
  'user',
  'login',
  'email',
  'account',
  'usernamevalue',
  'userid',
] as const;

const PASSWORD_ALIASES = [
  'password',
  'loginpassword',
  'pass',
  'passwordvalue',
  'pwd',
] as const;

const TYPE_ALIASES = ['type', 'itemtype', 'entrytype'] as const;
const NOTE_ALIASES = ['note', 'notes', 'extra', 'comment', 'comments'] as const;
const TOTP_ALIASES = ['otpauth', 'logintotp', 'totp', 'otp', '2fa', 'totpsecret'] as const;

const ALLOWED_ROW_TYPES = new Set(['login', 'password', 'web', 'website', 'webaccount', 'account']);

function normalizeHeader(cell: string): string {
  return cell.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Picks the CSV field delimiter from the first non-empty line (outside quotes).
 * Standard exports use `,`; localized Excel exports often use `;`.
 */
function detectCsvDelimiter(content: string): ',' | ';' | '\t' {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  let sawContent = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '"') {
      if (inQuotes && content[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
      sawContent = true;
      continue;
    }
    if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (sawContent) break;
      continue;
    }
    if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
      else if (ch === '\t') tabs++;
    }
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') sawContent = true;
  }

  if (commas > 0) return ',';
  if (semicolons > 0 && semicolons >= tabs) return ';';
  if (tabs > 0) return '\t';
  return ',';
}

/**
 * RFC 4180 CSV parser: handles UTF-8 BOM, quoted fields, escaped quotes (`""`),
 * and embedded newlines (e.g. multiline notes in Chrome/Bitwarden exports).
 */
export function parseCsvRows(rawContent: string, delimiter?: ',' | ';' | '\t'): string[][] {
  const content = rawContent.startsWith('\uFEFF') ? rawContent.slice(1) : rawContent;
  if (!content) return [];
  const sep = delimiter ?? detectCsvDelimiter(content);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && content[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function findColumn(headers: readonly string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const idx = headers.indexOf(alias);
    if (idx >= 0) return idx;
  }
  return -1;
}

function extractImportedOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  // Bitwarden and some managers can place multiple URIs on separate lines in one cell
  for (const part of trimmed.split(/\r?\n/)) {
    const candidate = part.trim();
    if (!candidate || candidate.toLowerCase() === 'http://sn') continue;
    const origin = toLoginOrigin(candidate);
    if (origin) return origin;
  }
  return null;
}

/**
 * Parses password CSV exports from Chrome, Edge, Brave, Opera, Vivaldi, Firefox, Safari,
 * Bitwarden, 1Password, KeePassXC, LastPass, and other standard CSV exporters.
 * Only HTTPS and local/LAN HTTP origins (`toLoginOrigin`) are accepted.
 */
export function parsePasswordsCsv(rawContent: string): ParsedPasswordsResult {
  const rows = parseCsvRows(rawContent);
  const headerIdx = rows.findIndex((r) => r.some((cell) => cell.trim() !== ''));
  if (headerIdx < 0) {
    return { items: [], recognizedFormat: false, invalid: 0, duplicates: 0 };
  }

  const headers = rows[headerIdx].map(normalizeHeader);
  const urlCol = findColumn(headers, URL_ALIASES);
  const usernameCol = findColumn(headers, USERNAME_ALIASES);
  const passwordCol = findColumn(headers, PASSWORD_ALIASES);
  const typeCol = findColumn(headers, TYPE_ALIASES);
  const noteCol = findColumn(headers, NOTE_ALIASES);
  const totpCol = findColumn(headers, TOTP_ALIASES);
  const formActionIdx = headers.indexOf('formactionorigin');
  const fallbackUrlCol = formActionIdx >= 0 && formActionIdx !== urlCol ? formActionIdx : -1;

  if (urlCol < 0 || passwordCol < 0) {
    return { items: [], recognizedFormat: false, invalid: 0, duplicates: 0 };
  }

  const seen = new Set<string>();
  const items: ImportedPassword[] = [];
  let invalid = 0;
  let duplicates = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.every((cell) => cell.trim() === '')) continue;

    if (typeCol >= 0) {
      const rowType = normalizeHeader(row[typeCol] ?? '');
      if (rowType && !ALLOWED_ROW_TYPES.has(rowType)) {
        invalid++;
        continue;
      }
    }

    const origin =
      extractImportedOrigin(row[urlCol] ?? '') ??
      (fallbackUrlCol >= 0 ? extractImportedOrigin(row[fallbackUrlCol] ?? '') : null);
    const username = (usernameCol >= 0 ? (row[usernameCol] ?? '') : '').trim();
    // Never trim passwords: leading/trailing spaces can be part of a real password
    const password = row[passwordCol] ?? '';

    if (
      !origin ||
      !password ||
      password.length > MAX_IMPORT_PASSWORD_LENGTH ||
      username.length > MAX_IMPORT_USERNAME_LENGTH
    ) {
      invalid++;
      continue;
    }

    const key = `${origin}\0${username}`;
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    const rawNote = noteCol >= 0 ? (row[noteCol] ?? '').trim() : '';
    const note = rawNote ? rawNote.slice(0, MAX_NOTE_LENGTH) : undefined;
    const rawTotp = totpCol >= 0 ? (row[totpCol] ?? '').trim() : '';
    const totp = rawTotp ? normalizeTotpInput(rawTotp) ?? undefined : undefined;
    items.push({
      origin,
      username,
      password,
      ...(note ? { note } : {}),
      ...(totp ? { totp } : {}),
    });
  }

  return { items, recognizedFormat: true, invalid, duplicates };
}

/** Decodes CSV bytes strictly as UTF-8, falling back to Windows-1254 on invalid UTF-8 bytes. */
function decodePasswordCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1254').decode(bytes);
  }
}

/** Reads a password CSV file from disk, refusing files larger than `MAX_PASSWORD_CSV_BYTES`. */
export function readPasswordCsvFile(filePath: string): ReadPasswordCsvResult {
  if (fs.statSync(filePath).size > MAX_PASSWORD_CSV_BYTES) {
    return { tooLarge: true, items: [], recognizedFormat: false, invalid: 0, duplicates: 0 };
  }
  const raw = decodePasswordCsvBytes(fs.readFileSync(filePath));
  return { tooLarge: false, ...parsePasswordsCsv(raw) };
}
