const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream, existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { MODEL_DIRECTORY, MODEL_FILES } = require('../src/local-asr.cjs');

const sha256 = '393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96';
const parent = path.join(__dirname, '..', 'local-data', 'standalone-models');
const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + MODEL_DIRECTORY + '.tar.bz2';

async function install() {
  const destination = path.join(parent, MODEL_DIRECTORY);
  if (existsSync(destination)) {
    if (!MODEL_FILES.every(file => existsSync(path.join(destination, file)))) {
      throw new Error('检测到不完整的模型目录，请移走后重新安装：' + destination);
    }
    console.log('本机模型已安装');
    return;
  }
  await fs.mkdir(parent, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(parent, 'download-'));
  try {
    const archive = path.join(tmp, 'asr.tar.bz2');
    console.log('下载 Qwen3-ASR-0.6B INT8（约 879 MB）…');
    const response = await fetch(url);
    if (!response.ok) throw new Error('模型下载失败，HTTP ' + response.status);
    await pipeline(response.body, createWriteStream(archive));
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== sha256) throw new Error('模型归档校验失败');
    execFileSync('tar', ['-xjf', archive, '-C', tmp], { windowsHide: true, stdio: 'inherit' });
    await fs.rename(path.join(tmp, MODEL_DIRECTORY), destination);
    console.log('模型已就绪，可以运行 npm run start:local');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

install().catch(error => { console.error(error.message); process.exitCode = 1; });
