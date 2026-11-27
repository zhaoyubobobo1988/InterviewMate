const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseUpdateChannel, checkUpdate, downloadUpdate } = require('../src/updates.cjs');

test('发布清单验证签名和 Windows 兼容性，安装包按已签名的长度和哈希校验', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-update-'));
  t.after(async () => {
    for (const name of await fs.readdir(directory)) await fs.rm(path.join(directory, name), { force: true });
    await fs.rmdir(directory);
  });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const channel = parseUpdateChannel({
    manifestUrl: 'https://release.example/v1/update.json',
    publicKey: publicKey.export({ format: 'pem', type: 'spki' }),
  });
  const packageBytes = Buffer.from('fixture installer');
  const payload = JSON.stringify({
    version: '0.2.0', arch: 'x64', minimumWindowsBuild: 19045, installer: 'InterviewMate.exe',
    sha256: createHash('sha256').update(packageBytes).digest('hex'), bytes: packageBytes.length,
  });
  const manifest = { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') };
  const environment = { version: '0.1.0', arch: 'x64', windowsBuild: 22631 };
  const response = () => Response.json(manifest);
  const result = await checkUpdate(channel, environment, response);
  assert.equal(result.available.version, '0.2.0');
  assert.match((await checkUpdate(channel, { ...environment, windowsBuild: 17763 }, response)).message, /不兼容/);
  await assert.rejects(checkUpdate(channel, environment, () => Response.json({ ...manifest, payload: payload + ' ' })), /签名/);
  await assert.rejects(downloadUpdate(result.available, directory, () => new Response(Buffer.alloc(packageBytes.length))), /校验失败/);
  assert.deepEqual(await fs.readdir(directory), []);
  const file = await downloadUpdate(result.available, directory, () => new Response(packageBytes));
  assert.deepEqual(await fs.readFile(file), packageBytes);
});
