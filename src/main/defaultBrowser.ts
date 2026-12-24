import { app, shell } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DefaultBrowserStatus } from '../shared/types';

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
export function buildOrbitRegistryEntries(target: LaunchCommandTarget): RegistryEntry[] {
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
      value: 'Workspace ve sekme uyutma odaklı özelleştirilebilir masaüstü tarayıcısı',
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

    { key: htmlProgRoot, value: 'Orbit Browser HTML Belgesi' },
    { key: htmlProgRoot, name: 'FriendlyTypeName', value: 'Orbit Browser HTML Belgesi' },
    { key: `${htmlProgRoot}\\DefaultIcon`, value: iconValue },
    { key: `${htmlProgRoot}\\shell`, value: 'open' },
    { key: `${htmlProgRoot}\\shell\\open\\command`, value: launchWithTarget }
  );

  return entries;
}

async function queryRegValue(key: string, valueName: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key, '/v', valueName], {
      windowsHide: true,
    });
    const lines = stdout.split(/\r?\n/);
    for (const line of lines) {
      const match = /^\s*(\S+)\s+REG_\S+\s+(.*)$/.exec(line);
      if (match && match[1].toLowerCase() === valueName.toLowerCase()) {
        return match[2].trim();
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * ProgId the user chose for a URL scheme. Newer Windows 11 builds store it under
 * `UserChoiceLatest\ProgId` and can leave a stale `UserChoice` behind, so the new key wins.
 */
export async function readUserChoiceProgId(
  scheme: string,
  query: (key: string, valueName: string) => Promise<string | null> = queryRegValue
): Promise<string | null> {
  const base = `HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\${scheme}`;
  return (
    (await query(`${base}\\UserChoiceLatest\\ProgId`, 'ProgId')) ||
    (await query(`${base}\\UserChoice`, 'ProgId'))
  );
}

export async function getDefaultBrowserStatus(): Promise<DefaultBrowserStatus> {
  if (process.platform !== 'win32') {
    return { supported: false, registered: false, isDefault: false };
  }

  const [registeredPath, httpProgId, httpsProgId] = await Promise.all([
    queryRegValue('HKCU\\Software\\RegisteredApplications', ORBIT_APP_KEY),
    readUserChoiceProgId('http'),
    readUserChoiceProgId('https'),
  ]);

  const registered =
    registeredPath?.toLowerCase() === ORBIT_CAPABILITIES_REL.toLowerCase();
  const isDefault = httpProgId === ORBIT_URL_PROG_ID && httpsProgId === ORBIT_URL_PROG_ID;

  return { supported: true, registered, isDefault };
}

export async function registerDefaultBrowser(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Bu özellik yalnızca Windows üzerinde desteklenir.' };
  }

  const appPath = app.getAppPath();
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'assets', 'orbit.ico')
    : path.join(appPath, 'assets', 'orbit.ico');

  const entries = buildOrbitRegistryEntries({
    execPath: process.execPath,
    appPath,
    iconPath,
    isPackaged: app.isPackaged,
  });

  try {
    for (const entry of entries) {
      const args = [
        'add',
        entry.key,
        ...(entry.name ? ['/v', entry.name] : ['/ve']),
        '/t',
        'REG_SZ',
        '/d',
        entry.value,
        '/f',
      ];
      await execFileAsync('reg.exe', args, { windowsHide: true });
    }
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', SH_CHANGE_NOTIFY_SCRIPT],
      { windowsHide: true }
    ).catch(() => undefined);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function registerAndOpenDefaultBrowserSettings(): Promise<{
  ok: boolean;
  status: DefaultBrowserStatus;
  error?: string;
}> {
  const reg = await registerDefaultBrowser();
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
