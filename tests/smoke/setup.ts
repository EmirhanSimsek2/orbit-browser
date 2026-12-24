/**
 * Runs before the app code. It moves the profile to a temporary folder, so a smoke run can never touch the
 * user's real one, and replaces the native dialogs, which nobody could answer.
 */
import '../../src/main/relaunch';
import { app, dialog } from 'electron';
import os from 'node:os';
import path from 'node:path';

const profile = process.env.ORBIT_SMOKE_PROFILE ?? '';
if (!profile || !path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
  console.error('Smoke test refused: ORBIT_SMOKE_PROFILE must be a folder inside the temporary folder.');
  process.exit(2);
}
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('downloads', path.join(profile, 'downloads'));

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
