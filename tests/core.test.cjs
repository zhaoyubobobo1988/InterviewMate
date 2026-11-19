const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../src/core.cjs');

async function server(t, handler) {
  const instance = http.createServer((request, response) => { Promise.resolve(handler(request, response)).catch(error => { response.destroy(error); }); });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections(); }));
  return `http://127.0.0.1:${instance.address().port}/v1`;
}

test('配置缺省、持久化、密钥不返回界面，以及无效配置显式报错', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-config-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const config = await core.loadConfig(file);
  assert.equal(config.asr.baseUrl, 'http://127.0.0.1:18085/v1');
  assert.equal(config.asr.model, 'Qwen/Qwen3-ASR-1.7B');
  assert.equal(core.publicConfig(config).asr.ready, false);
  config.asr = { baseUrl: 'http://127.0.0.1:1234/v1/', model: 'test-model', apiKey: 'test-secret' };
  const checked = core.validateConfig(config);
  assert.equal(checked.asr.baseUrl, 'http://127.0.0.1:1234/v1');
  await core.saveConfig(file, checked);
  assert.equal((await core.loadConfig(file)).asr.apiKey, 'test-secret');
  const visible = core.publicConfig(checked);
  assert.equal(visible.asr.hasKey, true);
  assert.equal(visible.asr.ready, true);
  assert(!JSON.stringify(visible).includes('test-secret'));
  config.asr.baseUrl = 'file:///C:/Windows';
  assert.throws(() => core.validateConfig(config), /HTTP/);
  await fs.writeFile(file, '{broken');
  await assert.rejects(core.loadConfig(file), /无法读取本地配置/);
});

test('ASR 请求真实经过本机 HTTP，发送标准 WAV 和模型字段', async t => {
  let requestBody, auth, route;
  const baseUrl = await server(t, async (request, response) => {
    const chunks = []; for await (const part of request) chunks.push(part);
    requestBody = Buffer.concat(chunks); auth = request.headers.authorization; route = request.url;
    response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ text: '列表和元组的区别' }));
  });
  const text = await core.transcribe({ baseUrl, model: 'asr-test', apiKey: 'test-key', hotwords: 'CNC\n滚珠丝杠' }, Buffer.alloc(3200), new AbortController().signal);
  assert.equal(text, '列表和元组的区别'); assert.equal(route, '/v1/audio/transcriptions'); assert.equal(auth, 'Bearer test-key');
  assert(requestBody.includes(Buffer.from('asr-test'))); assert(requestBody.includes(Buffer.from('RIFF'))); assert(requestBody.includes(Buffer.from('WAVE')));
  assert(requestBody.includes(Buffer.from('name="prompt"')));
  assert(requestBody.includes(Buffer.from('The following words may appear in the audio: CNC, 滚珠丝杠')));
  const wav = core.pcmToWav(Buffer.alloc(3200));
  assert.equal(wav.readUInt32LE(24), 16000); assert.equal(wav.readUInt16LE(22), 1); assert.equal(wav.readUInt16LE(34), 16); assert.equal(wav.length, 3244);
  await core.transcribe({ baseUrl, model: 'asr-test', apiKey: 'test-key', hotwords: '' }, Buffer.alloc(3200), new AbortController().signal);
  assert(!requestBody.includes(Buffer.from('name="prompt"')));
});

test('个人热词兼容旧配置、去重和持久化，并拒绝无效或超量词表', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-hotwords-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = structuredClone(core.DEFAULT_CONFIG);
  delete config.asr.hotwords;
  assert.equal(core.validateConfig(config).asr.hotwords, '');
  config.asr.hotwords = 'CNC，PLC；滚珠丝杠\r\ncnc\n 有限元分析 ';
  const checked = core.validateConfig(config);
  assert.equal(checked.asr.hotwords, 'CNC\nPLC\n滚珠丝杠\n有限元分析');
  const file = path.join(dir, 'config.json');
  await core.saveConfig(file, checked);
  assert.equal((await core.loadConfig(file)).asr.hotwords, checked.asr.hotwords);
  assert.equal(core.publicConfig(checked).asr.hotwords, checked.asr.hotwords);
  assert.throws(() => core.normalizeHotwords(12), /识别热词/);
  assert.throws(() => core.normalizeHotwords('a'.repeat(81)), /80/);
  assert.throws(() => core.normalizeHotwords(Array.from({ length: 101 }, (_, i) => `术语${i}`).join('\n')), /100/);
  assert.throws(() => core.normalizeHotwords('字'.repeat(3001)), /3000/);
});

test('转写服务鉴权失败会显示 HTTP 状态', async t => {
  const deniedUrl = await server(t, (_request, response) => { response.statusCode = 401; response.end('private error body'); });
  await assert.rejects(core.transcribe({ baseUrl: deniedUrl, model: 'test' }, Buffer.alloc(3200), new AbortController().signal), /HTTP 401/);
});

test('ASR 服务的容量和排队超时原因传到客户端', async t => {
  const baseUrl = await server(t, (_request, response) => {
    response.statusCode = 503;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ detail: { code: 'queue_deadline_exceeded', message: '语音请求等待超时，未开始识别' } }));
  });
  await assert.rejects(core.transcribe({ baseUrl, model: 'test' }, Buffer.alloc(3200), new AbortController().signal), /HTTP 503：语音请求等待超时/);
});

test('实际 Worklet 按 1600 采样分帧，输出有符号 16 位 PCM', async () => {
  let Processor; const messages = [];
  const context = { AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => messages.push(value) }; } }, registerProcessor: (_name, value) => { Processor = value; }, Int16Array, Math };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/ui/pcm-worklet.js'), 'utf8'), context);
  const processor = new Processor();
  for (let i = 0; i < 25; i++) processor.process([[new Float32Array(128).fill(0.5)]]);
  assert.equal(messages.length, 2); assert.equal(messages[0].pcm.byteLength, 3200);
  assert.equal(new Int16Array(messages[0].pcm)[0], 16384); assert.equal(messages[0].rms, 0.5);
});

test('真实分句器按静音窗口切分，纯静音不产生上传片段', async () => {
  const context = { window: {}, Int16Array, Math };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  const parts = [];
  const segmenter = new context.window.SpeechSegmenter({ threshold: 0.015, silenceMs: 500 }, value => parts.push(value));
  const push = rms => segmenter.push(new Int16Array(1600), rms);
  for (let i = 0; i < 20; i++) push(0);
  assert.equal(parts.length, 0);
  for (let i = 0; i < 3; i++) push(0.1);
  for (let i = 0; i < 4; i++) push(0);
  assert.equal(parts.length, 0);
  push(0); assert.equal(parts.length, 1); assert.equal(parts[0].byteLength, 32000);
});
