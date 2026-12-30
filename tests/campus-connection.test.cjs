const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { loadCampusConnection, createCampusConnection } = require('../src/campus-connection.cjs');

test('builds exclude connection files and expose no address getter', () => {
  const { build } = require('../package.json');
  assert.deepEqual(build.files, ['src/**/*', 'package.json', 'LICENSE']);
  assert.equal(build.extraResources, undefined);
  assert.deepEqual(require('../campus-connection.example.json'), { baseUrl: '' });
  let bridge;
  vm.runInNewContext(require('node:fs').readFileSync(require.resolve('../src/preload.cjs'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_, api) => { bridge = api; } },
      ipcRenderer: { on() {} },
    }),
  });
  assert.equal('getCampusConnection' in bridge, false);
});

test('packaged startup prompts for an external file before connecting, even with old settings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-profile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'InterviewMate', 'campus-connection.json');
  await fs.writeFile(path.join(root, 'config.local.json'), JSON.stringify({
    asr: { baseUrl: 'https://old.invalid/v1' },
  }));
  let ready, prompt, quit = false;
  const electron = {
    app: {
      isPackaged: true, setName() {}, setPath() {}, getPath: () => root,
      requestSingleInstanceLock: () => true, on() {}, quit() { quit = true; },
      whenReady: () => ({ then(fn) { ready = Promise.resolve().then(fn); return ready; } }),
    },
    dialog: { showMessageBox(value) { prompt = value; }, showErrorBox(_, message) { assert.fail(message); } },
    protocol: { registerSchemesAsPrivileged() {} },
  };
  vm.runInNewContext(await fs.readFile(require.resolve('../src/main.cjs'), 'utf8'), {
    __dirname: path.join(root, 'src'), console,
    require(name) {
      if (name === 'electron') return electron;
      return name.startsWith('./') ? require('../src/' + name.slice(2)) : require(name);
    },
  });
  await ready;
  assert.equal(quit, true);
  assert(prompt.detail.includes(file));
  assert(!prompt.detail.includes('old.invalid'));
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { baseUrl: '' });
  assert.equal(await loadCampusConnection(file), null);
  const source = JSON.stringify({ baseUrl: 'https://example.org/v1' });
  await fs.writeFile(file, source);
  const profile = await loadCampusConnection(file);
  assert.equal(profile.baseUrl, 'https://example.org/v1');
  assert.equal(profile.ca, undefined);
  assert.equal(await fs.readFile(file, 'utf8'), source);
  for (const invalid of ['{"baseUrl":bad.invalid}', '{"baseUrl":"http://bad.invalid/v1"}']) {
    await fs.writeFile(file, invalid);
    await assert.rejects(loadCampusConnection(file), e => e.message.includes(file) && !e.message.includes('bad.invalid'));
    assert.equal(await fs.readFile(file, 'utf8'), invalid);
  }
});

test('an invalid explicit CA or HTTP origin is rejected', () => {
  assert.throws(() => createCampusConnection({ baseUrl: 'https://localhost/v1', caCertificate: 'invalid' }));
  assert.throws(() => createCampusConnection({ baseUrl: 'http://localhost/v1' }), /HTTPS/);
});
