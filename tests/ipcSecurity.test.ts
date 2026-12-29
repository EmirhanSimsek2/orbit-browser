import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import {
  createHandleSecure,
  isAllowedRendererUrl,
  isFiniteNumber,
  isTrustedSender,
  requireString,
} from '../src/main/ipcSecurity';
import { normalizeFilePathForCompare } from '../src/main/fileUtils';
import { IPC_TOAST_DEDUPE_MS, unhandledIpcToastText } from '../src/renderer/ipcError';

const indexHtml = path.resolve('dist', 'renderer', 'index.html');
const indexUrl = pathToFileURL(indexHtml).toString();
const allowed = normalizeFilePathForCompare(indexHtml);

test('IPC: only the shell\'s own index.html counts as the renderer', () => {
  assert.equal(isAllowedRendererUrl(indexUrl, allowed), true);
  assert.equal(isAllowedRendererUrl(`${indexUrl}#panel`, allowed), true);
  const other = pathToFileURL(path.resolve('dist', 'renderer', 'other.html')).toString();
  for (const url of [undefined, '', 'not a url', 'https://example.com/index.html', other]) {
    assert.equal(isAllowedRendererUrl(url, allowed), false, String(url));
  }
  assert.equal(isAllowedRendererUrl(indexUrl, ''), false, 'nothing is allowed before the path is known');
});

test('IPC: the sender must be the top frame of the shell window', () => {
  // The window itself always shows the right address, so a fallback to it would hide a missing frame
  const shell = { getURL: () => indexUrl } as unknown as WebContents;
  const trusted = (sender: unknown, senderFrame: unknown, window: WebContents | null = shell) =>
    isTrustedSender({ sender, senderFrame } as unknown as IpcMainInvokeEvent, window, allowed);
  const top = { url: indexUrl, parent: null };

  assert.equal(trusted(shell, top), true);
  assert.equal(trusted(shell, null), false, 'the frame is gone');
  assert.equal(trusted(shell, { url: indexUrl, parent: top }), false, 'a subframe');
  assert.equal(trusted(shell, { url: 'https://evil.example/', parent: null }), false);
  assert.equal(trusted({ getURL: () => indexUrl }, top), false, 'another WebContents');
  assert.equal(trusted(shell, top, null), false, 'no window');
});

test('IPC: handleSecure never runs the handler for an untrusted sender', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  let trusted = false;
  const handleSecure = createHandleSecure(
    { handle: (channel, listener) => void handlers.set(channel, listener as never) },
    () => trusted
  );
  const calls: unknown[][] = [];
  handleSecure('orbit:test', (...args: unknown[]) => {
    calls.push(args);
    return 'done';
  });
  const call = () => handlers.get('orbit:test')!({}, 1, 'a');

  assert.throws(call, /Untrusted IPC sender blocked on channel orbit:test/);
  assert.deepEqual(calls, []);
  trusted = true;
  assert.equal(call(), 'done');
  assert.deepEqual(calls, [[1, 'a']]);
});

test('IPC: argument guards', () => {
  for (const value of [0, -1.5]) assert.equal(isFiniteNumber(value), true);
  for (const value of [NaN, Infinity, '5', null, undefined, {}]) assert.equal(isFiniteNumber(value), false);
  assert.equal(requireString('', 'input'), '');
  for (const value of [undefined, null, 5, {}, ['a']]) {
    assert.throws(() => requireString(value, 'input'), /Invalid IPC argument: input/);
  }
});

test('D13: unhandledIpcToastText formats IPC rejections, ignores other errors, and dedupes repeats within 5 s', () => {
  const ipcErr = new Error("Error invoking remote method 'orbit:close-tab': Error: disk full");
  const first = unhandledIpcToastText(ipcErr, null, 1_000);
  assert.deepEqual(first, {
    text: 'Action could not be completed. (disk full)',
    next: { lastText: 'Action could not be completed. (disk full)', lastAt: 1_000 },
  });

  // Same text within 5 s is suppressed
  assert.equal(unhandledIpcToastText(ipcErr, first.next, 1_000 + IPC_TOAST_DEDUPE_MS - 1), null);

  // Different IPC error within 5 s is shown
  const otherIpcErr = new Error("Error invoking remote method 'orbit:save': Error: permission denied");
  const second = unhandledIpcToastText(otherIpcErr, first.next, 2_000);
  assert.deepEqual(second, {
    text: 'Action could not be completed. (permission denied)',
    next: { lastText: 'Action could not be completed. (permission denied)', lastAt: 2_000 },
  });

  // Same text again after 5 s is shown again
  const afterWindow = unhandledIpcToastText(otherIpcErr, second.next, 2_000 + IPC_TOAST_DEDUPE_MS);
  assert.equal(afterWindow?.text, 'Action could not be completed. (permission denied)');

  // Turkish locale formatting
  const firstTr = unhandledIpcToastText(ipcErr, null, 1_000, 'tr');
  assert.equal(firstTr?.text, 'İşlem tamamlanamadı. (disk full)');

  // Non-IPC rejections are ignored
  for (const nonIpc of [new Error('Failed to fetch'), 'plain string', null, undefined, {}]) {
    assert.equal(unhandledIpcToastText(nonIpc, null, 10_000), null);
  }
});
