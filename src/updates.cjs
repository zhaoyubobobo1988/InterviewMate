const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function versionParts(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('更新版本号无效');
  return version.split('.').map(Number);
}

function compare(left, right) {
  const a = versionParts(left), b = versionParts(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function parseUpdateChannel(value) {
  if (value === undefined) return null;
  const url = new URL(value.manifestUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('更新清单地址须使用 HTTPS');
  const publicKey = createPublicKey(value.publicKey);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('更新签名公钥须为 Ed25519');
  return { url, publicKey };
}

async function checkUpdate(channel, environment, fetchService = fetch) {
  const response = await fetchService(channel.url.href, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('更新清单返回 HTTP ' + response.status);
  const { payload, signature } = await response.json();
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), channel.publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('更新清单签名校验失败');
  }
  const manifest = JSON.parse(payload);
  if (compare(manifest.version, environment.version) <= 0) return { message: '当前已是最新版本' };
  if (manifest.arch !== environment.arch || !Number.isInteger(manifest.minimumWindowsBuild) ||
      manifest.minimumWindowsBuild > environment.windowsBuild ||
      (manifest.minimumClientVersion && compare(environment.version, manifest.minimumClientVersion) < 0)) {
    return { message: '发现 ' + manifest.version + '，当前客户端或 Windows 版本不兼容' };
  }
  const installer = new URL(manifest.installer, channel.url);
  if (installer.origin !== channel.url.origin || installer.username || installer.password || installer.hash ||
      !installer.pathname.toLowerCase().endsWith('.exe') || typeof manifest.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(manifest.sha256) || !Number.isSafeInteger(manifest.bytes) || manifest.bytes <= 0) {
    throw new Error('更新包信息无效');
  }
  return {
    message: '可更新至 ' + manifest.version,
    available: { version: manifest.version, url: installer.href, sha256: manifest.sha256.toLowerCase(), bytes: manifest.bytes },
  };
}

async function downloadUpdate(update, folder, fetchService = fetch) {
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, randomUUID() + '.exe');
  const response = await fetchService(update.url, { redirect: 'error', signal: AbortSignal.timeout(300000) });
  if (!response.ok || !response.body) throw new Error('更新包下载失败');
  const hash = createHash('sha256');
  let bytes = 0;
  const verifyBytes = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > update.bytes) return done(new Error('更新包长度校验失败'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(response.body, verifyBytes, createWriteStream(file, { flags: 'wx' }));
    if (bytes !== update.bytes || hash.digest('hex') !== update.sha256) throw new Error('更新包校验失败');
    return file;
  } catch (error) {
    await fs.rm(file, { force: true });
    throw error;
  }
}

module.exports = { parseUpdateChannel, checkUpdate, downloadUpdate };
