// Starts the smoke test (tests/smoke) in Electron on a temporary profile and removes the profile afterwards.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const electronPath = require('electron');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-smoke-'));
const env = { ...process.env, ORBIT_SMOKE_PROFILE: profile };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.resolve(__dirname, '../dist/smoke/main.js')], { stdio: 'inherit', env });
child.on('exit', (code) => {
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    console.warn(`Could not remove ${profile}: ${err.message}`);
  }
  process.exit(code ?? 1);
});
