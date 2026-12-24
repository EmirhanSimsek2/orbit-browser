/**
 * Import this before everything else. IDE shells set ELECTRON_RUN_AS_NODE, and a program started from one passes it
 * on: Windows then runs Orbit's shortcut or link command as plain Node and nothing opens. Start again without it.
 */
import { spawn } from 'node:child_process';

export interface Relaunch {
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** What to start instead, or null when this is already a normal Electron process. */
export function planRelaunch(
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
  isElectronProcess: boolean
): Relaunch | null {
  if (!env.ELECTRON_RUN_AS_NODE || isElectronProcess) return null;
  const { ELECTRON_RUN_AS_NODE: _removed, ...clean } = env;
  return { args: argv.slice(1), env: clean };
}

// Plain Node (the tests) also has no `process.type`, but it is no Electron binary either
if (process.versions.electron) {
  const plan = planRelaunch(process.env, process.argv, process.type !== undefined);
  if (plan) {
    spawn(process.execPath, plan.args, { env: plan.env, detached: true, stdio: 'ignore' }).unref();
    process.exit(0);
  }
}
