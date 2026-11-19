const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const core = require('../src/core.cjs');
const { ServerAnswers, readEvents } = require('../src/server-answers.cjs');
const { KnowledgeStore, chunksOf } = require('../src/knowledge.cjs');

const payload = { systemPrompt: '自然口述', styleName: '面试示范', knowledge: { enabled: false, strict: false, topK: 5, chunks: [] } };
const sse = value => `data: ${JSON.stringify(value)}\n\n`;
async function server(t, handler) {
  const instance = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(error => res.destroy(error)); });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { instance.close(resolve); instance.closeAllConnections(); }));
  return { baseUrl: `http://127.0.0.1:${instance.address().port}/v1`, model: 'Qwen/Qwen3-ASR-1.7B', apiKey: 'personal-key', hotwords: 'MySQL\nRedis' };
}
async function body(req) { const chunks = []; for await (const part of req) chunks.push(part); return Buffer.concat(chunks); }

test('旧服务端配置保存为单一连接，并保留同一地址的个人密钥', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'answers-migration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'config.json');
  const legacy = structuredClone(core.DEFAULT_CONFIG);
  legacy.asr.hotwords = 'MySQL';
  legacy.ai = { mode: 'server', baseUrl: `${legacy.asr.baseUrl}/`, apiKey: 'old-answer-service-key', model: 'ignored' };
  await core.saveConfig(file, legacy);
  const loaded = await core.loadConfig(file, { saveMigration: true });
  assert.deepEqual(loaded.asr, { ...legacy.asr, apiKey: 'old-answer-service-key' });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { asr: loaded.asr, practice: legacy.practice });
  legacy.asr.apiKey = 'preferred-asr-service-key';
  await core.saveConfig(file, legacy);
  assert.equal((await core.loadConfig(file)).asr.apiKey, 'preferred-asr-service-key');
});

test('旧直连配置保留个人设置，云端密钥不会带到 InterviewMate 服务', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-migration-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'config.json');
  const legacy = structuredClone(core.DEFAULT_CONFIG);
  legacy.asr = { baseUrl: 'https://example.com/v1', model: 'old-asr', apiKey: 'old-asr-key', hotwords: 'CNC' };
  legacy.ai = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'old-model-key' };
  legacy.practice.answerSkill = 'custom';
  await core.saveConfig(file, legacy);
  const migrated = await core.loadConfig(file, { saveMigration: true });
  assert.deepEqual(migrated, { asr: { ...core.DEFAULT_CONFIG.asr, hotwords: 'CNC' }, practice: legacy.practice });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), migrated);
  legacy.asr = { ...core.DEFAULT_CONFIG.asr, apiKey: 'current-personal-key' };
  await core.saveConfig(file, legacy);
  assert.equal((await core.loadConfig(file)).asr.apiKey, 'current-personal-key');
});

test('仅同步已启用资料，片段和本机检索保持同一编号与内容', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'answers-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = await KnowledgeStore.open(path.join(root, 'knowledge.json'));
  await store.createCollection({ name: '项目' });
  const collectionId = store.snapshot().collections[0].id;
  await store.saveDocument({ collectionId, title: 'Redis', text: 'Redis 缓存有效期 47 分钟。' });
  await store.saveDocument({ collectionId, title: '排除', text: '不应上传的正文' });
  const excluded = store.snapshot().collections[0].documents[1].id;
  await store.setDocumentEnabled({ collectionId, documentId: excluded, enabled: false });
  assert.equal(store.forServer().chunks.length, 0);
  await store.saveSettings({ enabled: true, strict: true, topK: 3 });
  const selected = store.forServer();
  assert.equal(selected.chunks.length, 1);
  const { citation, ...source } = store.search('Redis')[0];
  assert.deepEqual(selected.chunks[0], source);
  assert(!JSON.stringify(selected).includes('不应上传'));
  assert(chunksOf('甲'.repeat(900) + '。' + '乙'.repeat(100)).every(chunk => chunk.text.length <= 900));
});

test('上下文只同步一次，重启丢失时只在未开始工作契约下重建；自动音频无需再发问题', async t => {
  let contexts = 0, answers = 0, audioRequests = 0;
  const provider = await server(t, async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer personal-key');
    const bytes = await body(req);
    if (req.url === '/v1/answer-context') {
      contexts++; assert.deepEqual(JSON.parse(bytes), payload);
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ contextId: `ctx-${contexts}`, ready: true })); return;
    }
    if (req.url === '/v1/answers') {
      answers++;
      if (answers === 2) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ detail: { code: 'answer_context_missing' } })); return; }
      assert.equal(JSON.parse(bytes).question, 'MySQL 是什么？');
    } else {
      audioRequests++; assert.equal(req.url, '/v1/audio/answers');
      assert(bytes.includes(Buffer.from('RIFF'))); assert(bytes.includes(Buffer.from('MySQL, Redis')));
      assert(bytes.includes(Buffer.from('Qwen/Qwen3-ASR-1.7B')));
    }
    res.setHeader('Content-Type', 'text/event-stream');
    const events = [...(audioRequests ? [{ type: 'transcript', text: 'MySQL 是什么？', elapsedMs: 12 }] : []), { type: 'queued', question: 'MySQL 是什么？' }, { type: 'delta', delta: '关系型数据库' }, { type: 'done' }];
    const stream = Buffer.from(events.map(sse).join('').replaceAll('\n', '\r\n'));
    for (let i = 0; i < stream.length; i += 5) res.write(stream.subarray(i, i + 5));
    res.end();
  });
  const client = new ServerAnswers(), events = [], signal = new AbortController().signal;
  await client.answer(provider, payload, 'MySQL 是什么？', value => events.push(value), signal);
  await client.answer(provider, payload, 'MySQL 是什么？', () => {}, signal);
  assert.equal(contexts, 2); assert.equal(answers, 3);
  await client.voice(provider, payload, Buffer.alloc(3200), value => events.push(value), signal);
  assert.equal(contexts, 2); assert.equal(audioRequests, 1); assert.equal(answers, 3);
  assert(events.some(event => event.type === 'transcript'));
  assert(events.some(event => event.delta === '关系型数据库'));
});

test('服务端错误和截断保持可见；取消实际关闭 HTTP 流', async t => {
  await assert.rejects(readEvents(new Response(sse({ type: 'delta', delta: '部分' }), { headers: { 'Content-Type': 'text/event-stream' } }), () => {}), /提前结束/);
  await assert.rejects(readEvents(new Response(sse({ type: 'error', message: 'DeepSeek 上游 402' }), { headers: { 'Content-Type': 'text/event-stream' } }), () => {}), /上游 402/);
  let closed;
  const disconnected = new Promise(resolve => { closed = resolve; });
  const provider = await server(t, async (req, res) => {
    await body(req);
    assert.equal(req.headers.authorization, 'Bearer personal-key');
    if (req.url.endsWith('answer-context')) { res.setHeader('Content-Type', 'application/json'); res.end('{"contextId":"ctx","ready":true}'); return; }
    res.setHeader('Content-Type', 'text/event-stream'); res.write(sse({ type: 'delta', delta: '首字' })); res.on('close', closed);
  });
  const controller = new AbortController();
  await assert.rejects(new ServerAnswers().answer(provider, payload, '问题', () => controller.abort(), controller.signal), /abort/i);
  await disconnected;
});

test('实际主进程自动链路在识别返回后继续读答案，同时可提交下一段；停止会取消两条流', { timeout: 10000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'answers-main-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let contextCount = 0, audioCount = 0;
  const provider = await server(t, async (req, res) => {
    const requestBody = await body(req);
    if (req.url.endsWith('answer-context')) { contextCount++; res.setHeader('Content-Type', 'application/json'); res.end('{"contextId":"ctx","ready":true}'); return; }
    assert.equal(req.url, '/v1/audio/answers'); audioCount++;
    const wavStart = requestBody.indexOf(Buffer.from('RIFF'));
    assert(wavStart >= 0);
    assert.equal(requestBody.readUInt32LE(wavStart + 40), audioCount === 1 ? core.MAX_AUDIO_BYTES : 3200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.write(sse({ type: 'transcript', text: 'Redis 缓存？' }) + sse({ type: 'queued', question: 'Redis 缓存？' }));
  });
  const config = { ...core.DEFAULT_CONFIG, asr: provider };
  await core.saveConfig(path.join(root, 'local-data/config.local.json'), config);
  const handlers = new Map(), events = []; let ready, window, cancelled;
  const stopped = new Promise(resolve => { cancelled = resolve; });
  class Window {
    constructor() { window = this; this.webContents = { setWindowOpenHandler() {}, on() {}, send(_channel, event) { events.push(event); if (events.filter(item => item.type === 'cancelled').length === 2) cancelled(); } }; }
    once() {} on() {} isDestroyed() { return false; } async loadURL() {}
  }
  const electron = {
    app: { setName() {}, setPath() {}, on() {}, quit() {}, getVersion: () => 'test', whenReady: () => ({ then(action) { ready = Promise.resolve().then(action); return ready; } }) },
    BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDisplayMediaRequestHandler() {} } }, Menu: { setApplicationMenu() {} },
    dialog: { showErrorBox(_title, message) { throw new Error(message); } },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name.startsWith('./') ? require(`../src/${name.slice(2)}`) : require(name),
    __dirname: path.join(root, 'src'), URL, Response, AbortController, ArrayBuffer, Buffer, console: { log() {}, error() {} },
  });
  await ready;
  const event = { sender: window.webContents, senderFrame: { url: 'workbench://app/index.html' } };
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(core.MAX_AUDIO_BYTES + 2) }), /5 分钟/);
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(3) }), /Int16 PCM/);
  for (const id of ['one', 'two']) {
    const result = await handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(id === 'one' ? core.MAX_AUDIO_BYTES : 3200), autoAnswer: true, id });
    assert.equal(result.text, 'Redis 缓存？');
  }
  assert.equal(audioCount, 2); assert.equal(contextCount, 1); assert(!events.some(item => item.type === 'done'));
  await handlers.get('answer:stop')(event);
  await stopped;
  assert.deepEqual(events.filter(item => item.type === 'cancelled').map(item => item.id).sort(), ['one', 'two']);
  const sameServer = { ...config, asr: { ...provider, apiKey: '' } };
  assert.equal((await handlers.get('config:save')(event, sameServer)).asr.hasKey, true);
  const changedServer = { ...config, asr: { ...provider, baseUrl: 'http://other.local/v1', apiKey: '' } };
  const updated = await handlers.get('config:save')(event, changedServer);
  assert.equal(updated.asr.hasKey, false);
  assert.equal(updated.asr.ready, false);
  await assert.rejects(handlers.get('answer:start')(event, { question: '问题' }), /个人访问密钥/);
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(3200) }), /个人访问密钥/);
});
