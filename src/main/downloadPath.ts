import fs from 'node:fs';
import path from 'node:path';

const MAX_BASE_LENGTH = 150;

/** A name Windows accepts: no path parts, alternate streams (`a.txt:b`), or dots and spaces at the end. */
export function toSafeFilename(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  const ext = path.extname(clean).slice(0, 20);
  const base = clean.slice(0, clean.length - path.extname(clean).length).slice(0, MAX_BASE_LENGTH);
  return `${base}${ext}` || 'download';
}

/** Where to save without asking: never over an existing file, so `a.pdf` becomes `a (1).pdf`. */
export function freeDownloadPath(
  dir: string,
  filename: string,
  isTaken: (file: string) => boolean = fs.existsSync
): string {
  const { name, ext } = path.parse(toSafeFilename(filename));
  let candidate = path.join(dir, `${name}${ext}`);
  for (let n = 1; isTaken(candidate); n++) candidate = path.join(dir, `${name} (${n})${ext}`);
  return candidate;
}

export function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
