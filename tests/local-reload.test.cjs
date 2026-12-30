const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('切页读取背景图只更新访问时间时不刷新，实际写入才刷新一次', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const file = path.join('ui', 'art', 'background.webp');
  const stat = { size: 64n, mtimeNs: 1n, atimeNs: 1n };
  let notify, reloads = 0;
  const files = {
    readdirSync: () => [file],
    statSync: () => stat,
    watch(_root, _options, listener) { notify = listener; },
  };
  const loader = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../scripts/local-reload.cjs'), 'utf8'), {
    __dirname, module: loader, setTimeout, clearTimeout,
    require: name => ({ 'node:fs': files, 'node:path': path, electron: {} })[name],
  });
  loader.exports({ once() {}, webContents: { reloadIgnoringCache() { reloads++; } } }, () => false);
  stat.atimeNs++;
  notify('change', file);
  t.mock.timers.tick(300);
  assert.equal(reloads, 0);
  stat.mtimeNs++;
  notify('rename', file);
  notify('change', file);
  t.mock.timers.tick(300);
  assert.equal(reloads, 1);
});
