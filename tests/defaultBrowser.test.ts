import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildOrbitRegistryEntries,
  checkRegistration,
  parseLaunchCommand,
  parseRegQueryValue,
  repairStaleRegistration,
  type LaunchCommandTarget,
  type RegistryEntry,
} from '../src/main/defaultBrowser';

/** A copy run from source in `dir`. */
const copyIn = (dir: string): LaunchCommandTarget => ({
  execPath: `${dir}\\node_modules\\electron\\dist\\electron.exe`,
  appPath: dir,
  iconPath: `${dir}\\assets\\orbit.ico`,
  isPackaged: false,
});

const HERE = copyIn('D:\\Yazılım Projeleri\\Işık Gölge Çağrı ş\\orbit');
const ELSEWHERE = copyIn('D:\\Eski Klasör\\orbit');
const URL_COMMAND = 'HKCU\\Software\\Classes\\OrbitBrowserURL\\shell\\open\\command';

/** An in-memory registry; the tests never reach the real one. */
function fakeRegistry(entries: RegistryEntry[]) {
  const id = (key: string, name = '') => `${key}|${name}`.toLowerCase();
  const values = new Map(entries.map((e) => [id(e.key, e.name), e.value]));
  const writes: RegistryEntry[] = [];
  return {
    values,
    writes,
    get: (key: string, name?: string) => values.get(id(key, name)),
    remove: (key: string, name?: string) => values.delete(id(key, name)),
    read: async (key: string, name?: string) => values.get(id(key, name)) ?? null,
    write: async (entry: RegistryEntry) => {
      writes.push(entry);
      values.set(id(entry.key, entry.name), entry.value);
    },
    notifyChanged: async () => undefined,
  };
}

const withoutDashes = (entries: RegistryEntry[]) =>
  entries.map((e) => ({ ...e, value: e.value.replace(' -- "%1"', ' "%1"') }));
/** Only the files of these copies exist. */
const onDisk = (...copies: LaunchCommandTarget[]) => {
  const paths = new Set(copies.flatMap((c) => [c.execPath, c.appPath]));
  return async (target: string) => paths.has(target);
};

test('default browser: a current registration is left alone', async () => {
  const registry = fakeRegistry(buildOrbitRegistryEntries(HERE));
  assert.equal((await checkRegistration(HERE, registry, onDisk(HERE))).registration, 'current');
  assert.equal(await repairStaleRegistration(HERE, registry, onDisk(HERE)), false);
  assert.deepEqual(registry.writes, []);
});

test('default browser: a registration whose program or app folder is gone is renewed', async () => {
  const onlyProgram = async (target: string) => target !== ELSEWHERE.appPath;
  const onlyFolder = async (target: string) => target !== ELSEWHERE.execPath;
  for (const exists of [onDisk(HERE), onlyProgram, onlyFolder]) {
    const registry = fakeRegistry(withoutDashes(buildOrbitRegistryEntries(ELSEWHERE)));
    assert.equal((await checkRegistration(HERE, registry, exists)).registration, 'stale');
    assert.equal(await repairStaleRegistration(HERE, registry, exists), true);

    assert.equal(registry.get(URL_COMMAND), `"${HERE.execPath}" "${HERE.appPath}" -- "%1"`);
    assert.equal((await checkRegistration(HERE, registry, exists)).registration, 'current');
    assert.ok([...registry.values.values()].every((value) => !value.includes(ELSEWHERE.appPath)));
    assert.ok(registry.writes.every((e) => e.key.startsWith('HKCU\\Software\\') && !e.key.includes('UserChoice')));
  }

  // Startup repair writes localized Windows descriptions when Turkish is active
  const trRegistry = fakeRegistry(withoutDashes(buildOrbitRegistryEntries(ELSEWHERE)));
  assert.equal(await repairStaleRegistration(HERE, trRegistry, onDisk(HERE), 'tr'), true);
  assert.equal(
    trRegistry.get('HKCU\\Software\\Clients\\StartMenuInternet\\OrbitBrowser\\Capabilities', 'ApplicationDescription'),
    'Workspace ve sekme uyutma odaklı özelleştirilebilir masaüstü tarayıcısı'
  );
});

test('default browser: Orbit never registers itself for the first time', async () => {
  const empty = fakeRegistry([]);
  assert.equal((await checkRegistration(HERE, empty, onDisk(HERE))).registration, 'none');
  assert.equal(await repairStaleRegistration(HERE, empty, onDisk(HERE)), false);
  assert.deepEqual(empty.writes, []);

  // Left-over commands without the Default Apps entry are no registration either
  const leftovers = fakeRegistry(buildOrbitRegistryEntries(ELSEWHERE));
  leftovers.remove('HKCU\\Software\\RegisteredApplications', 'OrbitBrowser');
  assert.equal(await repairStaleRegistration(HERE, leftovers, onDisk(HERE)), false);
  assert.deepEqual(leftovers.writes, []);
});

test('default browser: another working copy keeps its registration, whatever its command looks like', async () => {
  const other = buildOrbitRegistryEntries(ELSEWHERE);
  const packaged = buildOrbitRegistryEntries({ ...ELSEWHERE, isPackaged: true });
  const oneCommandHere = other.map((e) =>
    e.key === URL_COMMAND ? { ...e, value: e.value.replaceAll(ELSEWHERE.appPath, 'D:\\silindi') } : e
  );
  for (const entries of [other, withoutDashes(other), packaged, oneCommandHere]) {
    const registry = fakeRegistry(entries);
    const exists = onDisk(HERE, ELSEWHERE);
    assert.equal((await checkRegistration(HERE, registry, exists)).registration, 'otherCopy');
    assert.equal(await repairStaleRegistration(HERE, registry, exists), false);
    assert.deepEqual(registry.writes, []);
  }
});

test('default browser: an old command form of this copy is renewed, also with another letter case', async () => {
  const upper = withoutDashes(buildOrbitRegistryEntries({ ...HERE, execPath: HERE.execPath.replace('D:', 'd:') }));
  for (const entries of [withoutDashes(buildOrbitRegistryEntries(HERE)), upper]) {
    const registry = fakeRegistry(entries);
    assert.equal(await repairStaleRegistration(HERE, registry, onDisk(HERE)), true);
    assert.match(registry.get(URL_COMMAND) ?? '', / -- "%1"$/);
  }
});

test('default browser: a missing or unreadable command is reported but not repaired unasked', async () => {
  for (const value of [null, '(value not set)', '"%ProgramFiles%\\Orbit\\orbit.exe" "%1"']) {
    const registry = fakeRegistry(buildOrbitRegistryEntries(HERE));
    if (value === null) registry.remove(URL_COMMAND);
    else registry.values.set(`${URL_COMMAND}|`.toLowerCase(), value);
    assert.deepEqual(await checkRegistration(HERE, registry, onDisk(HERE)), {
      registration: 'stale',
      canAutoRepair: false,
    });
  }
});

test('default browser: the real file check handles spaces and Turkish letters', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit kayıt ğüşöçİ-'));
  try {
    const copy = copyIn(dir);
    fs.mkdirSync(path.dirname(copy.execPath), { recursive: true });
    fs.writeFileSync(copy.execPath, '');
    const registry = fakeRegistry(buildOrbitRegistryEntries(copy));
    assert.equal((await checkRegistration(HERE, registry)).registration, 'otherCopy');
    fs.rmSync(copy.execPath);
    assert.equal((await checkRegistration(HERE, registry)).registration, 'stale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('default browser: a failed write is reported to the caller', async () => {
  const registry = fakeRegistry(buildOrbitRegistryEntries(ELSEWHERE));
  registry.write = async () => {
    throw new Error('access denied');
  };
  await assert.rejects(repairStaleRegistration(HERE, registry, onDisk(HERE)), /access denied/);
});

test('parseLaunchCommand and parseRegQueryValue: spaces, Turkish letters and translated names', () => {
  const [exe, dir] = [HERE.execPath, HERE.appPath];
  assert.deepEqual(parseLaunchCommand(`"${exe}" "${dir}" -- "%1"`), { execPath: exe, appPath: dir });
  assert.deepEqual(parseLaunchCommand(`"${exe}" -- "%1"`), { execPath: exe });
  assert.deepEqual(parseLaunchCommand('C:\\orbit\\orbit.exe "%1"'), { execPath: 'C:\\orbit\\orbit.exe' });
  assert.equal(parseLaunchCommand(''), null);
  assert.equal(parseLaunchCommand('orbit.exe "%1"'), null);

  const output = (name: string, value: string) => `\r\nHKEY_CURRENT_USER\\Software\\X\r\n    ${name}    REG_SZ    ${value}\r\n\r\n`;
  assert.equal(parseRegQueryValue(output('(Varsayılan)', `"${exe}" "${dir}"`)), `"${exe}" "${dir}"`);
  assert.equal(parseRegQueryValue(output('ProgId', 'OrbitBrowserURL')), 'OrbitBrowserURL');
  assert.equal(parseRegQueryValue(output('URL Protocol', '')), '');
  assert.equal(parseRegQueryValue('ERROR: not found\r\n'), null);
});
