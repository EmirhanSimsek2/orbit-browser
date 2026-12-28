/**
 * Runs before the app code. It moves the profile to a temporary folder, so a smoke run can never touch the
 * user's real one, and replaces the native dialogs, which nobody could answer, and the Windows registry.
 */
import '../../src/main/relaunch';
import { app, dialog } from 'electron';
import os from 'node:os';
import path from 'node:path';
import { buildOrbitRegistryEntries, windowsRegistry, type RegistryEntry } from '../../src/main/defaultBrowser';

const profile = process.env.ORBIT_SMOKE_PROFILE ?? '';
if (!profile || !path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
  console.error('Smoke test refused: ORBIT_SMOKE_PROFILE must be a folder inside the temporary folder.');
  process.exit(2);
}
// Behind another window Chromium stops drawing and slows timers down, and the tests would wait in vain
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('downloads', path.join(profile, 'downloads'));

/** Replaces the user's registry. At the start Orbit is registered in a folder that no longer exists. */
export const registryValues = new Map<string, string>();
const registryId = (key: string, name = '') => `${key}|${name}`;
const setRegistryValue = (e: RegistryEntry) => void registryValues.set(registryId(e.key, e.name), e.value);
export const registerMovedCopy = () => {
  const appPath = path.join(profile, 'taşınmış klasör');
  const execPath = path.join(appPath, 'electron.exe');
  buildOrbitRegistryEntries({ appPath, execPath, iconPath: appPath, isPackaged: false }).forEach(setRegistryValue);
};
registerMovedCopy();
Object.assign(windowsRegistry, {
  read: async (key: string, name?: string) => registryValues.get(registryId(key, name)) ?? null,
  write: async (entry: RegistryEntry) => setRegistryValue(entry),
  notifyChanged: async () => undefined,
} satisfies typeof windowsRegistry);

/** Button indexes for the next dialogs; without one the dialog is cancelled. */
export const dialogAnswers: number[] = [];
export const dialogs: Array<{ title?: string; message?: string }> = [];

type Options = { title?: string; message?: string; cancelId?: number };
const answer = (args: unknown[]): number => {
  const options = args[args.length - 1] as Options;
  dialogs.push(options);
  return dialogAnswers.shift() ?? options.cancelId ?? 0;
};
Object.assign(dialog, {
  showMessageBox: async (...args: unknown[]) => ({ response: answer(args), checkboxChecked: false }),
  showMessageBoxSync: (...args: unknown[]) => answer(args),
  showErrorBox: (title: string, message: string) => void dialogs.push({ title, message }),
});
