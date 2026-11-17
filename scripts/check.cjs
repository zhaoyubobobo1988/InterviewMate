const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
for (const directory of ['src', 'scripts', 'tests']) {
  for (const name of fs.readdirSync(directory, { recursive: true })) {
    if (!/\.(c?js)$/.test(name)) continue;
    const file = path.join(directory, name);
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(result.status || 1); }
  }
}
console.log('PASS: JavaScript syntax');
