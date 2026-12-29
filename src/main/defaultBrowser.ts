import { app, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type {
  DefaultBrowserRegistration,
  DefaultBrowserResult,
  DefaultBrowserStatus,
  UiLanguage,
} from '../shared/types';
import { normalizeFilePathForCompare } from './fileUtils';

const execFileAsync = promisify(execFile);

export const ORBIT_APP_KEY = 'OrbitBrowser';
export const ORBIT_URL_PROG_ID = 'OrbitBrowserURL';
export const ORBIT_HTML_PROG_ID = 'OrbitBrowserHTML';
const ORBIT_CAPABILITIES_REL = `Software\\Clients\\StartMenuInternet\\${ORBIT_APP_KEY}\\Capabilities`;

const HTML_FILE_EXTENSIONS = ['.htm', '.html', '.shtml', '.xhtml', '.xht'];
const URL_SCHEMES = ['http', 'https'];

const SH_CHANGE_NOTIFY_SCRIPT =
  'Add-Type -Namespace Win32 -Name Shell -MemberDefinition \'[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, int uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);\'; [Win32.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)';

export interface RegistryEntry {
  key: string;
  name?: string;
  value: string;
}

export interface LaunchCommandTarget {
  execPath: string;
  appPath: string;
  iconPath: string;
  isPackaged: boolean;
}

/** Build the HKCU Windows registry entries that register Orbit Browser in Default Apps. */
export function buildOrbitRegistryEntries(
  target: LaunchCommandTarget,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): RegistryEntry[] {
  const launchBase = target.isPackaged
    ? `"${target.execPath}"`
    : `"${target.execPath}" "${target.appPath}"`;
  // Nothing after `--` is read as a switch, whatever the clicked link looks like
  const launchWithTarget = `${launchBase} -- "%1"`;
  const iconValue = `${target.iconPath},0`;

  const clientRoot = `HKCU\\Software\\Clients\\StartMenuInternet\\${ORBIT_APP_KEY}`;
  const capsRoot = `${clientRoot}\\Capabilities`;
  const urlProgRoot = `HKCU\\Software\\Classes\\${ORBIT_URL_PROG_ID}`;
  const htmlProgRoot = `HKCU\\Software\\Classes\\${ORBIT_HTML_PROG_ID}`;

  const entries: RegistryEntry[] = [
    { key: 'HKCU\\Software\\RegisteredApplications', name: ORBIT_APP_KEY, value: ORBIT_CAPABILITIES_REL },

    { key: clientRoot, value: 'Orbit Browser' },
    { key: `${clientRoot}\\DefaultIcon`, value: iconValue },
    { key: `${clientRoot}\\shell\\open\\command`, value: launchBase },

    { key: capsRoot, name: 'ApplicationName', value: 'Orbit Browser' },
    {
      key: capsRoot,
      name: 'ApplicationDescription',
      value: t(lang, 'defaultBrowser.appDesc'),
    },
    { key: capsRoot, name: 'ApplicationIcon', value: iconValue },
    { key: `${capsRoot}\\StartMenu`, name: 'StartMenuInternet', value: ORBIT_APP_KEY },
  ];

  for (const scheme of URL_SCHEMES) {
    entries.push({ key: `${capsRoot}\\URLAssociations`, name: scheme, value: ORBIT_URL_PROG_ID });
  }
  for (const ext of HTML_FILE_EXTENSIONS) {
    entries.push({ key: `${capsRoot}\\FileAssociations`, name: ext, value: ORBIT_HTML_PROG_ID });
  }

  entries.push(
    { key: urlProgRoot, value: 'Orbit Browser URL' },
    { key: urlProgRoot, name: 'URL Protocol', value: '' },
    { key: urlProgRoot, name: 'FriendlyTypeName', value: 'Orbit Browser URL' },
    { key: `${urlProgRoot}\\DefaultIcon`, value: iconValue },
    { key: `${urlProgRoot}\\shell`, value: 'open' },
    { key: `${urlProgRoot}\\shell\\open\\command`, value: launchWithTarget },

    { key: htmlProgRoot, value: t(lang, 'defaultBrowser.htmlDoc') },
    { key: htmlProgRoot, name: 'FriendlyTypeName', value: t(lang, 'defaultBrowser.htmlDoc') },
    { key: `${htmlProgRoot}\\DefaultIcon`, value: iconValue },
    { key: `${htmlProgRoot}\\shell`, value: 'open' },
    { key: `${htmlProgRoot}\\shell\\open\\command`, value: launchWithTarget }
  );

  return entries;
}

const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const REG_EXE = path.join(SYSTEM32, 'reg.exe');

/**
 * The value in the output of a `reg query` for one value. The name of the default value is translated ("(Varsayılan)"),
 * so it is not compared.
 */
export function parseRegQueryValue(stdout: string): string | null {
  return /^ +\S.*? +REG_\S+ *(.*)$/m.exec(stdout)?.[1].trim() ?? null;
}

/** Reads one value (the default one without `valueName`); null when it is missing or cannot be read. */
async function queryRegValue(key: string, valueName?: string): Promise<string | null> {
  try {
    // reg.exe prints in the console code page; without 65001 (UTF-8) a path with ş, ğ or ı arrives broken
    const query = `chcp 65001>nul & "${REG_EXE}" query "${key}" ${valueName ? `/v "${valueName}"` : '/ve'}`;
    const { stdout } = await execFileAsync(path.join(SYSTEM32, 'cmd.exe'), ['/d', '/s', '/c', `"${query}"`], {
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    return parseRegQueryValue(stdout);
  } catch {
    return null;
  }
}

async function writeRegEntry(entry: RegistryEntry): Promise<void> {
  const name = entry.name ? ['/v', entry.name] : ['/ve'];
  await execFileAsync(REG_EXE, ['add', entry.key, ...name, '/t', 'REG_SZ', '/d', entry.value, '/f'], {
    windowsHide: true,
  });
}

async function notifyAssociationsChanged(): Promise<void> {
  await execFileAsync(
    path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', SH_CHANGE_NOTIFY_SCRIPT],
    { windowsHide: true }
  );
}

export interface RegistryAccess {
  read(key: string, valueName?: string): Promise<string | null>;
  write(entry: RegistryEntry): Promise<void>;
  notifyChanged(): Promise<void>;
}

/** The only way to the real registry. The smoke test replaces these functions, so it cannot write there. */
export const windowsRegistry: RegistryAccess = {
  read: queryRegValue,
  write: writeRegEntry,
  notifyChanged: notifyAssociationsChanged,
};

/** The program and, for a copy run from source, the app folder that a registered command starts. */
export function parseLaunchCommand(command: string): { execPath: string; appPath?: string } | null {
  const [execPath, next] = Array.from(command.matchAll(/"([^"]*)"|(\S+)/g), (m) => m[1] ?? m[2]);
  if (!execPath || !path.win32.isAbsolute(execPath)) return null;
  return next && path.win32.isAbsolute(next) ? { execPath, appPath: next } : { execPath };
}

/** False only when the path is certainly gone; a folder that cannot be read still counts as there. */
async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

type CommandState = 'current' | 'outdated' | 'gone' | 'otherCopy' | 'unknown';

async function checkCommand(
  command: string | null,
  expected: string,
  exists: (target: string) => Promise<boolean>
): Promise<CommandState> {
  if (command?.toLowerCase() === expected.toLowerCase()) return 'current';
  const found = command ? parseLaunchCommand(command) : null;
  if (!found) return 'unknown';
  const own = parseLaunchCommand(expected);
  const samePath = (a?: string, b?: string) =>
    a && b ? normalizeFilePathForCompare(a) === normalizeFilePathForCompare(b) : a === b;
  if (samePath(found.execPath, own?.execPath) && samePath(found.appPath, own?.appPath)) return 'outdated';
  if (!(await exists(found.execPath))) return 'gone';
  if (found.appPath && !(await exists(found.appPath))) return 'gone';
  return 'otherCopy';
}

export interface RegistrationCheck {
  registration: DefaultBrowserRegistration;
  /** Stale, and the commands show that no other working copy owns the registration. */
  canAutoRepair: boolean;
}

/** Compares the registered open commands with the ones this copy would write. */
export async function checkRegistration(
  target: LaunchCommandTarget,
  registry: Pick<RegistryAccess, 'read'> = windowsRegistry,
  exists: (target: string) => Promise<boolean> = pathExists
): Promise<RegistrationCheck> {
  const capabilities = await registry.read('HKCU\\Software\\RegisteredApplications', ORBIT_APP_KEY);
  if (capabilities?.toLowerCase() !== ORBIT_CAPABILITIES_REL.toLowerCase()) {
    return { registration: 'none', canAutoRepair: false };
  }

  const commands = buildOrbitRegistryEntries(target).filter((e) => e.key.endsWith('\\shell\\open\\command'));
  const states = await Promise.all(
    commands.map(async (e) => checkCommand(await registry.read(e.key), e.value, exists))
  );
  if (states.includes('otherCopy')) return { registration: 'otherCopy', canAutoRepair: false };
  if (states.every((s) => s === 'current')) return { registration: 'current', canAutoRepair: false };
  return { registration: 'stale', canAutoRepair: states.includes('gone') || states.includes('outdated') };
}

async function writeRegistration(
  target: LaunchCommandTarget,
  registry: RegistryAccess,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<void> {
  for (const entry of buildOrbitRegistryEntries(target, lang)) await registry.write(entry);
  // Only refreshes Explorer's icons and names; the entries work without it
  await registry.notifyChanged().catch(() => undefined);
}

/**
 * Renews an existing registration that points to a moved or deleted copy, or has an old form of this copy's command.
 * Never registers Orbit for the first time and never takes over from another working copy. True when it wrote.
 */
export async function repairStaleRegistration(
  target: LaunchCommandTarget,
  registry: RegistryAccess = windowsRegistry,
  exists: (target: string) => Promise<boolean> = pathExists,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<boolean> {
  const { canAutoRepair } = await checkRegistration(target, registry, exists);
  if (canAutoRepair) await writeRegistration(target, registry, lang);
  return canAutoRepair;
}

function currentLaunchTarget(): LaunchCommandTarget {
  const appPath = app.getAppPath();
  return {
    execPath: process.execPath,
    appPath,
    iconPath: path.join(app.isPackaged ? process.resourcesPath : appPath, 'assets', 'orbit.ico'),
    isPackaged: app.isPackaged,
  };
}

/** Runs in the background after the window is up; a failure is only logged. */
export async function repairRegistrationOnStartup(lang: UiLanguage = DEFAULT_UI_LANGUAGE): Promise<void> {
  if (process.platform !== 'win32') return;
  try {
    await repairStaleRegistration(currentLaunchTarget(), windowsRegistry, pathExists, lang);
  } catch (err) {
    console.error('[DefaultBrowser] Could not repair the Windows registration:', err);
  }
}

/**
 * ProgId the user chose for a URL scheme. Newer Windows 11 builds store it under
 * `UserChoiceLatest\ProgId` and can leave a stale `UserChoice` behind, so the new key wins.
 */
export async function readUserChoiceProgId(
  scheme: string,
  query: (key: string, valueName: string) => Promise<string | null> = windowsRegistry.read
): Promise<string | null> {
  const base = `HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\${scheme}`;
  return (
    (await query(`${base}\\UserChoiceLatest\\ProgId`, 'ProgId')) ||
    (await query(`${base}\\UserChoice`, 'ProgId'))
  );
}

export async function getDefaultBrowserStatus(): Promise<DefaultBrowserStatus> {
  if (process.platform !== 'win32') {
    return { supported: false, registration: 'none', isDefault: false };
  }

  const [{ registration }, httpProgId, httpsProgId] = await Promise.all([
    checkRegistration(currentLaunchTarget()),
    readUserChoiceProgId('http'),
    readUserChoiceProgId('https'),
  ]);

  const isDefault = httpProgId === ORBIT_URL_PROG_ID && httpsProgId === ORBIT_URL_PROG_ID;

  return { supported: true, registration, isDefault };
}

export async function registerDefaultBrowser(
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, error: t(lang, 'defaultBrowser.windowsOnly') };
  }

  try {
    await writeRegistration(currentLaunchTarget(), windowsRegistry, lang);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** The user's own repair: also replaces the registration of another copy. */
export async function repairDefaultBrowser(
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<DefaultBrowserResult> {
  const result = await registerDefaultBrowser(lang);
  return { ...result, status: await getDefaultBrowserStatus() };
}

export async function registerAndOpenDefaultBrowserSettings(
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): Promise<DefaultBrowserResult> {
  const reg = await registerDefaultBrowser(lang);
  if (!reg.ok) {
    return {
      ok: false,
      status: await getDefaultBrowserStatus(),
      error: reg.error,
    };
  }

  try {
    await shell.openExternal('ms-settings:defaultapps');
    return {
      ok: true,
      status: await getDefaultBrowserStatus(),
    };
  } catch (err) {
    return {
      ok: false,
      status: await getDefaultBrowserStatus(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
