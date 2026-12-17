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
  assert.equal(config.asr.baseUrl, '');
  assert.equal(config.asr.model, 'Qwen/Qwen3-ASR-1.7B');
  assert.equal(core.publicConfig(config).asr.ready, false);
  config.asr = { baseUrl: 'http://127.0.0.1:1234/v1/', model: 'test-model', apiKey: 'test-secret' };
  const checked = core.validateConfig(config);
  assert.equal(checked.asr.baseUrl, 'http://127.0.0.1:1234/v1');
  await core.saveConfig(file, checked);
  assert.equal((await core.loadConfig(file)).asr.apiKey, 'test-secret');
  const visible = core.publicConfig(checked);
  assert.equal('baseUrl' in visible.asr, false);
  assert.equal('apiKey' in visible.asr, false);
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

test('HTTP 转写接收旧服务的请求编号，并检测回传的题目编号冲突', async t => {
  const result = { text: 'Redis 为什么快？', request_id: 'asr-1' };
  const baseUrl = await server(t, (request, response) => {
    request.resume();
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(result));
  });
  const provider = { baseUrl, model: 'asr-test' };
  const transcribe = () => core.transcribeResult(provider, Buffer.alloc(3200), undefined, 'question-1');
  assert.deepEqual(await transcribe(), result);
  result.question_id = 'question-2';
  await assert.rejects(transcribe, /题目编号不匹配/);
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

test('长音频跨越停顿和普通时长上限，只在手动结束时提交完整 PCM，随后恢复自动分段', async () => {
  const context = { window: {}, Int16Array, Math };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  const parts = [], expected = [];
  const segmenter = new context.window.SpeechSegmenter({ threshold: 0.015, silenceMs: 500 }, value => parts.push(value));
  const push = (value, rms) => {
    const pcm = new Int16Array(1600).fill(value);
    expected.push(...pcm);
    segmenter.push(pcm, rms);
  };
  // 开启时保留已经采到、尚未提交的问句开头。
  push(1, 0.1); push(2, 0.1);
  segmenter.setLongAudioMode(true);
  for (let i = 2; i < 1200; i++) push(i, i % 200 < 10 ? 0.1 : 0);
  assert.equal(parts.length, 0, '两分钟和长停顿均不触发上传');
  segmenter.setLongAudioMode(false);
  assert.equal(parts.length, 1);
  assert.deepEqual(new Int16Array(parts[0]), new Int16Array(expected), '每一帧及其顺序完整保留');
  segmenter.setLongAudioMode(false);
  assert.equal(parts.length, 1, '重复结束不会重复提交');
  for (let i = 0; i < 3; i++) segmenter.push(new Int16Array(1600), 0.1);
  for (let i = 0; i < 5; i++) segmenter.push(new Int16Array(1600), 0);
  assert.equal(parts.length, 2, '结束长音频后恢复按静音自动提交');
});

test('长音频保留起始静音，停止采音会提交剩余整段，纯静音不上传', async () => {
  const context = { window: {}, Int16Array, Math, clearTimeout };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  const parts = [];
  const capture = new context.window.AudioCapture({ threshold: 0.015, silenceMs: 500 }, () => {}, value => parts.push(value), () => {});
  capture.segmenter.setLongAudioMode(true);
  for (let i = 0; i < 400; i++) capture.segmenter.push(new Int16Array(1600), 0);
  capture.segmenter.setLongAudioMode(false);
  assert.equal(parts.length, 0);
  capture.segmenter.setLongAudioMode(true);
  for (let i = 0; i < 20; i++) capture.segmenter.push(new Int16Array(1600), 0);
  for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600).fill(1000), 0.1);
  await capture.stop();
  assert.equal(parts.length, 1);
  assert.equal(parts[0].byteLength, 23 * 3200);
  await capture.stop();
  assert.equal(parts.length, 1);
});

test('长音频达到五分钟时停止并提交一次，停止后不再收集已排队的帧', async () => {
  const context = {
    window: {}, Int16Array, Math, clearTimeout,
    AudioContext: class {
      sampleRate = 16000;
      audioWorklet = { addModule: async () => {} };
      createGain() { return { gain: {}, connect() {} }; }
      async resume() {}
      async close() { this.state = 'closed'; }
    },
    AudioWorkletNode: class {
      port = {};
      connect(node) { return node; }
      disconnect() {}
    },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  const parts = [], endings = [];
  const capture = new context.window.AudioCapture({ threshold: 0.015, silenceMs: 500 }, () => {}, value => parts.push(value), reason => { endings.push(reason); void capture.stop(); });
  capture.segmenter.setLongAudioMode(true);
  await capture.prepare();
  for (let i = 0; i < 3010; i++) capture.worklet.port.onmessage({ data: { rms: 0.1, pcm: new Int16Array(1600).buffer } });
  assert.deepEqual(endings, ['long-audio-limit']);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].byteLength, 300 * 32000);
  assert.equal(parts[0].byteLength, core.MAX_AUDIO_BYTES);
  assert.equal(capture.segmenter.frames.length, 0);
});

test('五分钟 PCM 作为一个 WAV 请求发出，不拆分或截断', async t => {
  const pcm = Buffer.alloc(core.MAX_AUDIO_BYTES, 1);
  let requests = 0;
  const baseUrl = await server(t, async (request, response) => {
    requests++;
    const chunks = []; for await (const part of request) chunks.push(part);
    const body = Buffer.concat(chunks), start = body.indexOf(Buffer.from('RIFF'));
    assert(start >= 0);
    assert.equal(body.readUInt32LE(start + 40), pcm.length);
    assert.deepEqual(body.subarray(start + 44, start + 44 + pcm.length), pcm);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ text: '一个完整的问题' }));
  });
  assert.equal(await core.transcribe({ baseUrl, model: 'test' }, pcm, new AbortController().signal), '一个完整的问题');
  assert.equal(requests, 1);
});
