/**
 * Identity key of a bookmark URL: scheme and host ignore case, path and query do not. Main toggles bookmarks
 * by it and the renderer draws the star by it.
 */
export function bookmarkUrlKey(url: string): string {
  let key = url.trim();
  try {
    key = new URL(key).toString();
  } catch {
    // not absolute: compare the text as it is
  }
  // A trailing slash inside a query or fragment is part of its value
  return /[?#]/.test(key) ? key : key.replace(/\/+$/, '');
}
