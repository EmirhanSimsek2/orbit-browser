import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

export const MAX_LOG_BYTES = 256 * 1024;
const MAX_ENTRY_LENGTH = 4000;
const URL_RE = /\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi;

/** Visited addresses must not reach the disk this way, least of all those of a private workspace. */
export function redactAddresses(text: string): string {
  return text.replace(URL_RE, '[address]');
}

/** Appends errors to one file and keeps the previous one, so the two never grow past twice the limit. */
export class ErrorLog {
  readonly filePath: string;

  constructor(dir: string) {
    this.filePath = path.join(dir, 'orbit.log');
  }

  write(...parts: unknown[]): void {
    try {
      const text = redactAddresses(format(...parts)).slice(0, MAX_ENTRY_LENGTH);
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      if (fs.existsSync(this.filePath) && fs.statSync(this.filePath).size > MAX_LOG_BYTES) {
        fs.renameSync(this.filePath, `${this.filePath}.old`);
      }
      fs.appendFileSync(this.filePath, `${new Date().toISOString()} ${text}\n`);
    } catch {
      // The log is only a help: a full disk must not cause the next error
    }
  }

  /** Everything the main process reports with console.error also goes to the file. */
  captureConsoleErrors(): void {
    const original = console.error.bind(console);
    console.error = (...parts: unknown[]) => {
      original(...parts);
      this.write(...parts);
    };
  }
}
