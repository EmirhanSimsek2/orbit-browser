/**
 * Preload of web pages (top frame only). It runs in the isolated world and exposes nothing to the page.
 * It tells main about login forms and submitted logins, and fills one when main says so.
 */
import { ipcRenderer } from 'electron';
import { PAGE_IPC } from '../shared/ipc';
import {
  type FieldInfo,
  findFillTargets,
  isPasswordField,
  isPasswordToggleControl,
  readLogin,
  readUsernameStep,
} from '../shared/loginForm';

type Root = Document | ShadowRoot | HTMLFormElement;

/** Single-page apps draw their form late, so "no login form here" is said only after this wait. */
const SETTLE_MS = 1000;
const SETTLE_FALLBACK_MS = 5000;
const OUTCOME_POLL_MS = 500;
const OUTCOME_MAX_POLLS = 40;
/** The password step of a two-step login may be drawn late; after this the user has left the login. */
const USERNAME_KEEP_MS = 30_000;

/** Fields once seen as passwords: a "show password" button turns them into text fields. */
const passwordInputs = new WeakSet<HTMLInputElement>();
/** Shadow root of the last focused field; `document.querySelectorAll` does not look inside. */
let shadowRoot: ShadowRoot | null = null;
let rememberedUsername = '';
let forgetTimer: ReturnType<typeof setTimeout> | undefined;
let outcomeTimer: ReturnType<typeof setInterval> | undefined;

function describe(input: HTMLInputElement): FieldInfo {
  if (input.type === 'password') passwordInputs.add(input);
  const box = input.getBoundingClientRect();
  return {
    type: passwordInputs.has(input) ? 'password' : input.type,
    autocomplete: input.autocomplete || input.getAttribute('autocomplete') || '',
    name: `${input.name} ${input.id}`,
    value: input.value,
    visible: box.width > 0 && box.height > 0 && input.checkVisibility({ visibilityProperty: true }),
    fillable:
      !input.disabled &&
      !input.readOnly &&
      box.width >= 4 &&
      box.height >= 4 &&
      input.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  };
}

function collect(root: Root): { inputs: HTMLInputElement[]; fields: FieldInfo[] } {
  const inputs = Array.from(root.querySelectorAll('input'));
  return { inputs, fields: inputs.map(describe) };
}

function pageRoot(): Document | ShadowRoot {
  return shadowRoot?.host.isConnected && shadowRoot.querySelector('input') ? shadowRoot : document;
}

const hasPasswordField = () => collect(pageRoot()).fields.some(isPasswordField);

/** `settled`: also say that there is no login form, which main reads as "the login worked". */
function reportForm(settled: boolean): void {
  const { fields } = collect(pageRoot());
  const targets = findFillTargets(fields);
  const fillable = targets.password >= 0 ? 'password' : targets.username >= 0 ? 'username' : 'none';
  if (settled || fillable !== 'none') {
    ipcRenderer.send(PAGE_IPC.LOGIN_FORM, fillable, fields.some(isPasswordField));
  }
}

/** Single-page apps log in without leaving the page; there the form disappears instead. */
function watchOutcome(): void {
  clearInterval(outcomeTimer);
  let polls = 0;
  let missing = 0;
  outcomeTimer = setInterval(() => {
    missing = hasPasswordField() ? 0 : missing + 1;
    if (missing >= 2) {
      rememberUsername('');
      ipcRenderer.send(PAGE_IPC.LOGIN_DONE);
    }
    if (missing >= 2 || ++polls >= OUTCOME_MAX_POLLS) clearInterval(outcomeTimer);
  }, OUTCOME_POLL_MS);
}

function rememberUsername(username: string): void {
  clearTimeout(forgetTimer);
  forgetTimer = undefined;
  rememberedUsername = username;
}

const hasLoginStep = () => {
  const { fields } = collect(pageRoot());
  return fields.some(isPasswordField) || readUsernameStep(fields) !== '';
};

/** Later navigations inside the app do not restart the wait, or a busy page would keep the name forever. */
function forgetUsernameUnlessLoginReturns(): void {
  if (!rememberedUsername || forgetTimer !== undefined || hasLoginStep()) return;
  forgetTimer = setTimeout(() => {
    forgetTimer = undefined;
    if (!hasLoginStep()) rememberUsername('');
  }, USERNAME_KEEP_MS);
}

function reportAttempt(form: HTMLFormElement | null): void {
  const { fields } = collect(form ?? pageRoot());
  const login = readLogin(fields, rememberedUsername);
  if (login) {
    // The username is kept: after a wrong password the user tries again on the same step
    ipcRenderer.send(PAGE_IPC.LOGIN_ATTEMPT, login.username, login.password);
    watchOutcome();
  } else {
    const username = readUsernameStep(fields);
    if (username) rememberUsername(username);
  }
}

function setValue(input: HTMLInputElement, value: string): void {
  input.focus();
  input.value = value;
  // Frameworks keep their own copy of the value and update it only on these events
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Innermost target, also inside open shadow roots. */
const targetOf = (event: Event) => event.composedPath()[0];

function start(): void {
  // Capture phase on window: the page cannot stop these events before they arrive here
  window.addEventListener(
    'submit',
    (event) => {
      if (event.isTrusted && event.target instanceof HTMLFormElement) reportAttempt(event.target);
    },
    true
  );
  window.addEventListener(
    'click',
    (event) => {
      const target = targetOf(event);
      if (!event.isTrusted || !(target instanceof Element)) return;
      const button = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
      if (!button) return;
      const label = [
        button.getAttribute('aria-label'),
        button.getAttribute('title'),
        button.getAttribute('name'),
        button.id,
      ]
        .filter(Boolean)
        .join(' ');
      if (
        isPasswordToggleControl({
          type: button.getAttribute('type') ?? undefined,
          ariaPressed: button.getAttribute('aria-pressed'),
          label,
          text: button instanceof HTMLInputElement ? button.value : (button.textContent ?? ''),
        })
      ) {
        return;
      }
      reportAttempt(button.closest('form'));
    },
    true
  );
  window.addEventListener(
    'keydown',
    (event) => {
      const target = targetOf(event);
      if (event.isTrusted && event.key === 'Enter' && target instanceof HTMLInputElement) reportAttempt(target.form);
    },
    true
  );
  window.addEventListener(
    'focusin',
    (event) => {
      const target = targetOf(event);
      if (!(target instanceof HTMLInputElement)) return;
      const root = target.getRootNode();
      shadowRoot = root instanceof ShadowRoot ? root : null;
      reportForm(false);
    },
    true
  );

  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    reportForm(true);
  };
  window.addEventListener('DOMContentLoaded', () => {
    reportForm(false);
    setTimeout(settle, SETTLE_FALLBACK_MS);
  });
  window.addEventListener('load', () => setTimeout(settle, SETTLE_MS));

  ipcRenderer.on(PAGE_IPC.CHECK_FORM, () =>
    setTimeout(() => {
      forgetUsernameUnlessLoginReturns();
      reportForm(true);
    }, SETTLE_MS)
  );

  ipcRenderer.on(
    PAGE_IPC.FILL,
    (_event, login: { origin: string; username: string; password: string }) => {
      if (login.origin !== location.origin) return; // the page changed while the login was on its way
      const { inputs, fields } = collect(pageRoot());
      const targets = findFillTargets(fields);
      if (targets.username >= 0 && login.username) setValue(inputs[targets.username], login.username);
      if (targets.password >= 0) setValue(inputs[targets.password], login.password);
    }
  );
}

if (location.protocol === 'https:' || location.protocol === 'http:') start();
