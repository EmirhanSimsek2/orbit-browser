/**
 * Comparison key for "is this page bookmarked": scheme and host are case-insensitive, the path is not, and
 * trailing slashes are irrelevant. Must match `bookmarkUrlKey` in the main process, which toggles the bookmark.
 */
export function bookmarkKey(url: string): string {
  let key = url.trim();
  try {
    key = new URL(key).toString(); // lowercases scheme and host only
  } catch {
    // not absolute: compare the text as it is
  }
  // A trailing slash inside a query or fragment is part of its value
  return /[?#]/.test(key) ? key : key.replace(/\/+$/, '');
}
