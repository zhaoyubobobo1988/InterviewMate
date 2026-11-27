const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AccountPreferences, accountKey } = require('../src/account-preferences.cjs');

test('旧偏好迁移给首个账号，另一个账号从默认值开始，修改窗口透明度保留热词', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-prefs-'));
  const file = path.join(directory, 'preferences.json');
  t.after(async () => { await fs.rm(file, { force: true }); await fs.rmdir(directory); });
  const first = { username: 'first', baseUrl: 'https://127.0.0.1:8443/v1' };
  const second = { ...first, username: 'second' };
  const defaults = { hotwords: '', practice: { systemPrompt: '' }, windowPrivacy: false, windowOpacity: 1 };
  const legacy = { ...defaults, hotwords: '旧热词', practice: { systemPrompt: '旧提示词' } };
  const prefs = new AccountPreferences(file);
  assert.deepEqual(await prefs.load(accountKey(first), legacy, defaults), legacy);
  assert.deepEqual(await prefs.load(accountKey(second), legacy, defaults), defaults);
  await prefs.save(accountKey(first), { windowOpacity: 0.7 });
  assert.deepEqual(await new AccountPreferences(file).load(accountKey(first), legacy, defaults), { ...legacy, windowOpacity: 0.7 });
  const restarted = { ...first, baseUrl: 'https://127.0.0.1:9000/v1' };
  assert.equal(accountKey(first, true), accountKey(restarted, true));
  assert.notEqual(accountKey(first), accountKey(restarted));
});
