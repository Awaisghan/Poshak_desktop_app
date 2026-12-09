const { spawnSync } = require('child_process');
const path = require('path');

const electronBin = require('electron');
const vitestEntry = path.resolve(__dirname, '../node_modules/vitest/vitest.mjs');
const args = [vitestEntry, ...process.argv.slice(2)];

const result = spawnSync(electronBin, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
  },
});

process.exit(result.status ?? 1);
