/** Turkish message plus the technical detail, without Electron's "Error invoking remote method" prefix. */
export function ipcErrorText(message: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : '';
  const detail = raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '').trim();
  return detail ? `${message} (${detail})` : message;
}
