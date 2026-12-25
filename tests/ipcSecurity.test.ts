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
