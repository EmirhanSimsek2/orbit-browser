import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sanitizePageUrl } from './urlUtils';

const BROWSER_FILE_EXTENSIONS = new Set([
  '.htm',
  '.html',
  '.xhtml',
  '.shtml',
  '.mhtml',
  '.svg',
  '.webp',
  '.avif',
  '.pdf',
]);

export interface ExtractLaunchUrlsOptions {
  isPackaged?: boolean;
  appPath?: string;
  cwd?: string;
  isExistingFile?: (filePath: string) => boolean;
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function defaultIsExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isSupportedFileUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'file:') return null;
    const ext = path.extname(fileURLToPath(parsed)).toLowerCase();
    return BROWSER_FILE_EXTENSIONS.has(ext) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Validate a URL already extracted from OS launch args (allows http, https, and browser-safe file:// URLs). */
export function isAllowedLaunchUrl(raw: string): boolean {
  return Boolean(sanitizePageUrl(raw) || isSupportedFileUrl(raw));
}

/** Convert a single OS command-line argument into a safe http/https/file URL, or null if not an openable target. */
export function sanitizeLaunchArg(
  raw: string,
  opts: Pick<ExtractLaunchUrlsOptions, 'cwd' | 'isExistingFile'> = {}
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    return sanitizePageUrl(trimmed);
  }
  if (/^file:\/\//i.test(trimmed)) {
    return isSupportedFileUrl(trimmed);
  }
  // Reject other explicit schemes (javascript:, data:, mailto:, ms-settings:, etc.) while allowing Windows drive letters like C:\...
  if (/^[a-z]{2,}[a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }

  const resolved = opts.cwd ? path.resolve(opts.cwd, trimmed) : path.resolve(trimmed);
  const ext = path.extname(resolved).toLowerCase();
  if (!BROWSER_FILE_EXTENSIONS.has(ext)) {
    return null;
  }
  const exists = opts.isExistingFile ?? defaultIsExistingFile;
  if (!exists(resolved)) {
    return null;
  }
  return pathToFileURL(resolved).toString();
}

/**
 * Extract deduplicated, validated URLs/HTML files from Electron `process.argv` or `second-instance`
 * `commandLine` arguments, ignoring the executable, Chromium flags, and the unpackaged app path.
 */
export function extractLaunchUrls(
  argv: string[],
  opts: ExtractLaunchUrlsOptions = {}
): string[] {
  const isPackaged = Boolean(opts.isPackaged);
  const baseDir = opts.cwd || opts.appPath || process.cwd();
  const normalizedAppPath =
    !isPackaged && opts.appPath ? normalizePathForCompare(opts.appPath) : null;
  const normalizedMainEntry =
    !isPackaged && opts.appPath
      ? normalizePathForCompare(path.join(opts.appPath, 'dist', 'main', 'index.js'))
      : null;

  const result: string[] = [];
  const seen = new Set<string>();
  let afterDoubleDash = false;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    const trimmed = arg.trim();
    if (!trimmed) continue;

    if (!afterDoubleDash && trimmed === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && trimmed.startsWith('-')) {
      continue;
    }

    if (!isPackaged && normalizedAppPath) {
      if (trimmed === '.') continue;
      if (!/^[a-z]{2,}[a-z0-9+.-]*:/i.test(trimmed)) {
        const normalizedArg = normalizePathForCompare(path.resolve(baseDir, trimmed));
        if (normalizedArg === normalizedAppPath || normalizedArg === normalizedMainEntry) {
          continue;
        }
      }
    }

    const safeUrl = sanitizeLaunchArg(trimmed, {
      cwd: opts.cwd,
      isExistingFile: opts.isExistingFile,
    });
    if (safeUrl && !seen.has(safeUrl)) {
      seen.add(safeUrl);
      result.push(safeUrl);
    }
  }

  return result;
}
