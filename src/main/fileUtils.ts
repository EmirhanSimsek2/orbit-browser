import fs from 'node:fs';
import path from 'node:path';

const READ_RETRY_DELAYS_MS = [20, 40, 80, 160, 300];

/** Absolute form for comparing two paths; Windows ignores case. */
export function normalizeFilePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sleepSync(ms: number): void {
  try {
    const buf = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(buf, 0, 0, ms);
  } catch {
    // SharedArrayBuffer unavailable in restricted environments; retry immediately without busy-waiting
  }
}

function isTransientLockError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

export type FileReadResult =
  | { status: 'ok'; raw: string }
  | { status: 'missing' }
  | { status: 'unreadable'; error: unknown };

/**
 * Read a text file, waiting briefly for antivirus/backup locks to clear.
 * `unreadable` says nothing about the content, so callers must not treat the file as corrupt.
 */
export function readFileWithRetrySync(
  filePath: string,
  retryDelaysMs: readonly number[] = READ_RETRY_DELAYS_MS
): FileReadResult {
  for (let attempt = 0; ; attempt++) {
    try {
      return { status: 'ok', raw: fs.readFileSync(filePath, 'utf-8') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
      if (!isTransientLockError(error) || attempt >= retryDelaysMs.length) {
        return { status: 'unreadable', error };
      }
      sleepSync(retryDelaysMs[attempt]);
    }
  }
}

/** `<file>.<label>-<timestamp>`, with a suffix when that name is already taken. */
export function asidePath(filePath: string, label: string): string {
  const base = `${filePath}.${label}-${Date.now()}`;
  let candidate = base;
  for (let n = 1; fs.existsSync(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

/** Keeps the content for a later rescue but frees the name. False when the file could not be moved. */
export function quarantineCorruptFile(filePath: string): boolean {
  try {
    if (fs.existsSync(filePath)) fs.renameSync(filePath, asidePath(filePath, 'corrupt'));
    return true;
  } catch (err) {
    console.error(`[Files] Could not move the corrupt file aside: ${path.basename(filePath)}`, err);
    return false;
  }
}

export function writeFileAtomicSync(destPath: string, content: string | Uint8Array): void {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    // Unlike writeSync, writeFileSync loops until every byte is written. Bytes have no encoding.
    fs.writeFileSync(fd, content, typeof content === 'string' ? 'utf-8' : undefined);
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close failure
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
  fs.closeSync(fd);

  // Retry transient Windows EPERM / EBUSY locks (e.g. Windows Defender scanning)
  const maxAttempts = 4;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isTransientLockError(err)) {
        break;
      }
      sleepSync(15 * (attempt + 1));
    }
  }

  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup failure
  }
  throw lastErr;
}
