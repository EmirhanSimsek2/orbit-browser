const { spawn } = require('node:child_process');
const path = require('node:path');
const electronPath = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.resolve(__dirname, '..')], {
  stdio: 'inherit',
  windowsHide: false,
  env,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
