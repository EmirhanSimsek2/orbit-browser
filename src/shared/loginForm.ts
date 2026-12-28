/** Decides which inputs of a page are its login fields. Works on plain descriptions, so it needs no DOM. */

export interface FieldInfo {
  /** `type`, or 'password' for a field that a "show password" button has turned into text. */
  type: string;
  autocomplete: string;
  /** `name` and `id` of the input, joined. */
  name: string;
  value: string;
  /** On the page. A field that is disabled while the login is being sent still counts. */
  visible: boolean;
  /** Also clearly shown and editable: only such a field may be filled. */
  fillable: boolean;
}

const TEXT_TYPES = new Set(['text', 'email', 'tel', '']);
/** Card security codes, one-time codes and captchas must never be saved as a password or a username. */
const NOT_A_LOGIN_NAME = /cvv|cvc|csc|otp|captcha|one.?time|passcode|sms|search/i;
const USERNAME_NAME = /user|e?mail|login|identifier|account/i;

const tokens = (f: FieldInfo) => f.autocomplete.toLowerCase().split(/\s+/);
const isExcluded = (f: FieldInfo) =>
  tokens(f).some((t) => t === 'one-time-code' || t.startsWith('cc-')) || NOT_A_LOGIN_NAME.test(f.name);

export const isPasswordField = (f: FieldInfo) => f.type === 'password' && f.visible && !isExcluded(f);
const isTextField = (f: FieldInfo) => TEXT_TYPES.has(f.type) && !isExcluded(f);
const isUsernameField = (f: FieldInfo) => isTextField(f) && tokens(f).includes('username');

function findLastIndex(fields: FieldInfo[], test: (f: FieldInfo) => boolean): number {
  for (let i = fields.length - 1; i >= 0; i--) if (test(fields[i])) return i;
  return -1;
}

/** The password being submitted. In a change form that is the new one, not the old one. */
function pickPassword(fields: FieldInfo[]): string {
  const filled = fields.filter((f) => isPasswordField(f) && f.value);
  if (filled.length <= 1) return filled[0]?.value ?? '';
  const marked = filled.find((f) => tokens(f).includes('new-password'));
  if (marked) return marked.value;
  const last = filled[filled.length - 1].value;
  if (filled.length === 2 || filled[filled.length - 2].value === last) return last;
  return ''; // three different values: no way to tell
}

function pickUsername(fields: FieldInfo[]): string {
  const passwordAt = fields.findIndex(isPasswordField);
  const before = fields
    .slice(0, passwordAt < 0 ? fields.length : passwordAt)
    .filter((f) => f.value.trim());
  // The second step of a two-step login often keeps the username in a hidden input
  for (const test of [
    isUsernameField,
    (f: FieldInfo) => isTextField(f) && f.visible,
    (f: FieldInfo) => (isTextField(f) || f.type === 'hidden') && !isExcluded(f) && USERNAME_NAME.test(f.name),
  ]) {
    const at = findLastIndex(before, test);
    if (at >= 0) return before[at].value.trim();
  }
  return '';
}

/** What the user is submitting, or null when these fields hold no password. */
export function readLogin(
  fields: FieldInfo[],
  rememberedUsername = ''
): { username: string; password: string } | null {
  const password = pickPassword(fields);
  return password ? { username: pickUsername(fields) || rememberedUsername, password } : null;
}

/** Username typed in the first step of a two-step login, or ''. */
export function readUsernameStep(fields: FieldInfo[]): string {
  const at = fields.findIndex(
    (f) => f.visible && f.value.trim() !== '' && (isUsernameField(f) || (isTextField(f) && f.type === 'email'))
  );
  return at < 0 ? '' : fields[at].value.trim();
}

/**
 * True for a button inside a form that only toggles password visibility rather than submitting.
 */
export function isPasswordToggleControl(control: {
  type?: string;
  ariaPressed?: string | null;
  /** Accessible name, title, name and id, joined. */
  label?: string;
  /** What the button shows. */
  text?: string;
}): boolean {
  if (control.type?.toLowerCase() === 'submit') return false;
  if (control.ariaPressed === 'true' || control.ariaPressed === 'false') return true;
  const text = control.text?.trim() ?? '';
  if (/^(show|hide|göster|gizle)$/i.test(text)) return true;
  return /\b(show|hide|reveal|toggle)[-_ ]?(pass|password|pwd)|(şifre(yi)?|parola(yı)?)\s*(göster|gizle)/i.test(
    `${control.label ?? ''} ${text}`
  );
}

/** Indexes of the fields to fill, -1 for none. */
export function findFillTargets(fields: FieldInfo[]): { username: number; password: number } {
  const canFill = (f: FieldInfo) => f.visible && f.fillable;
  let password = fields.findIndex(
    (f) => canFill(f) && isPasswordField(f) && tokens(f).includes('current-password')
  );
  if (password < 0) {
    password = fields.findIndex((f) => canFill(f) && isPasswordField(f) && !tokens(f).includes('new-password'));
  }
  if (password < 0) {
    return { username: fields.findIndex((f) => canFill(f) && isUsernameField(f)), password };
  }
  const before = fields.slice(0, password);
  let username = findLastIndex(before, (f) => canFill(f) && isUsernameField(f));
  if (username < 0) username = findLastIndex(before, (f) => canFill(f) && isTextField(f));
  return { username, password };
}

const OLD_PASSWORD_NAME = /(^|[^a-z])(old|current|existing)[-_ ]*(pass|pwd)|mevcut|eski/i;
const NEW_PASSWORD_NAME = /(^|[^a-z])(new|create|signup|register|confirm|repeat|retype)[-_ ]*(pass|pwd)|yeni/i;

/**
 * Indexes of fillable password fields for inserting a generated password.
 * Prefers `new-password` fields (including confirm-password pairs) and never targets `current-password`
 * or a plain single-field login form.
 */
export function findGenerateTargets(fields: FieldInfo[]): number[] {
  const canFillPassword = (f: FieldInfo) => f.visible && f.fillable && isPasswordField(f);
  const isCurrent = (f: FieldInfo) => tokens(f).includes('current-password');
  const newPw = fields
    .map((f, i) => (canFillPassword(f) && !isCurrent(f) && tokens(f).includes('new-password') ? i : -1))
    .filter((i) => i >= 0);
  if (newPw.length > 0) return newPw;

  const hasCurrent = fields.some((f) => canFillPassword(f) && isCurrent(f));
  const candidates = fields
    .map((f, i) => (canFillPassword(f) && !isCurrent(f) ? i : -1))
    .filter((i) => i >= 0);
  if (candidates.length === 0) return [];
  if (hasCurrent) return candidates.slice(-2);
  if (candidates.length >= 3) return candidates.slice(-2);
  if (candidates.length === 2) {
    return OLD_PASSWORD_NAME.test(fields[candidates[0]].name) ? [candidates[1]] : candidates;
  }
  return NEW_PASSWORD_NAME.test(fields[candidates[0]].name) ? candidates : [];
}
