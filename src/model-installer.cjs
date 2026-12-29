const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream, existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const { MODEL_DIRECTORY, hasModel } = require('./local-asr.cjs');

const MODEL_BYTES = 878702423;
const SHA256 = '393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96';
const URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + MODEL_DIRECTORY + '.tar.bz2';

async function installModel(parent, { file, signal, progress = () => {}, request = fetch } = {}) {
  const destination = path.join(parent, MODEL_DIRECTORY);
  if (hasModel(destination)) return;
  if (existsSync(destination)) throw new Error('检测到不完整的模型目录，请移走后重新安装：' + destination);
  await fs.mkdir(parent, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(parent, 'download-'));
  try {
    const archive = path.join(tmp, 'asr.tar.bz2');
    const phase = file ? '正在导入' : '正在下载';
    progress({ phase, percent: 0 });
    let source;
    if (file) source = createReadStream(file);
    else {
      const response = await request(URL, { signal });
      if (!response.ok) throw new Error('模型下载失败，HTTP ' + response.status);
      source = response.body;
    }
    const hash = createHash('sha256');
    let bytes = 0, sent = 0;
    await pipeline(source, async function* (stream) {
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > MODEL_BYTES) throw new Error('文件大小与官方压缩包不符');
        hash.update(chunk);
        const percent = Math.floor(bytes * 100 / MODEL_BYTES);
        if (percent > sent) { progress({ phase, percent }); sent = percent; }
        yield chunk;
      }
    }, createWriteStream(archive, { flags: 'wx' }), { signal });
    if (hash.digest('hex') !== SHA256) throw new Error('模型压缩包校验失败，请使用官方原始文件');
    signal?.throwIfAborted();
    progress({ phase: '已通过校验，正在解压' });
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    await promisify(execFile)(tar, ['-xjf', archive, '-C', tmp, MODEL_DIRECTORY + '/conv_frontend.onnx',
      MODEL_DIRECTORY + '/encoder.int8.onnx', MODEL_DIRECTORY + '/decoder.int8.onnx', MODEL_DIRECTORY + '/tokenizer',
      MODEL_DIRECTORY + '/README.md'], { windowsHide: true });
    signal?.throwIfAborted();
    const folder = path.join(tmp, MODEL_DIRECTORY);
    if (!hasModel(folder)) throw new Error('未解压出完整的模型文件');
    await fs.rename(folder, destination);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

const TURN_FILE = 'smart-turn-v3.2-cpu.onnx';
const TURN_URL = 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/' + TURN_FILE;
const TURN_SHA256 = '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f';

async function installSmartTurn(parent, request = fetch) {
  const file = path.join(parent, TURN_FILE);
  const installed = existsSync(file);
  let bytes;
  if (installed) bytes = await fs.readFile(file);
  else {
    const response = await request(TURN_URL, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error('Smart Turn 下载失败，HTTP ' + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== TURN_SHA256) throw new Error('Smart Turn 模型校验失败');
  if (!installed) {
    await fs.mkdir(parent, { recursive: true });
    const temp = file + '.tmp';
    await fs.writeFile(temp, bytes);
    await fs.rename(temp, file);
  }
  return file;
}

module.exports = { installModel, installSmartTurn };
