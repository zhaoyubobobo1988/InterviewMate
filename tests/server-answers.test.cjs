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

test('校内回答随题发送风格和提示词，直接取得 SSE', async t => {
  const requests = [];
  const provider = {
    ...await server(t, async (req, res) => {
      requests.push({
        route: req.url, session: req.headers['x-interview-session-id'],
        authorization: req.headers.authorization, payload: JSON.parse(await body(req)),
      });
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(sse({ type: 'done', question_id: 'campus-question' }));
    }),
    apiKey: 'ims_test-session',
    interviewId: 'test-interview',
  };
  const events = [];
  await new ServerAnswers().answer(
    provider, payload, 'MySQL 用什么索引？', event => events.push(event),
    new AbortController().signal, { question_id: 'campus-question', request_id: 'asr-request' },
  );
  assert.deepEqual(requests, [{
    route: '/v1/answers/stream', session: 'test-interview', authorization: 'Bearer ims_test-session',
    payload: {
      question: 'MySQL 用什么索引？', question_id: 'campus-question', request_id: 'asr-request',
      settings: { systemPrompt: payload.systemPrompt, styleName: payload.styleName },
    },
  }]);
  assert.equal(events.at(-1).type, 'done');
});

test('服务端知识库仅在用户开启时随回答请求发送', async t => {
  const received = [];
  const provider = await server(t, async (req, res) => {
    const value = JSON.parse(await body(req));
    if (req.url === '/v1/answer-context') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ contextId: 'ctx', ready: true }));
      return;
    }
    received.push(value);
    res.setHeader('Content-Type', 'text/event-stream');
    res.end(sse({ type: 'done', question_id: value.question_id }));
  });
  const answers = new ServerAnswers();
  const signal = new AbortController().signal;
  await answers.answer(provider, payload, '普通题', () => {}, signal, { question_id: 'plain' });
  await answers.answer(provider, payload, '检索题', () => {}, signal, { question_id: 'rag' }, true);
  await answers.answer({ ...provider, interviewId: 'campus' }, payload, '校内检索题', () => {}, signal, { question_id: 'campus-rag' }, true);
  assert.equal(received[0].knowledge_mode, undefined);
  assert.equal(received[1].knowledge_mode, 'server');
  assert.equal(received[2].knowledge_mode, 'server');
  assert.equal(received[2].contextId, undefined);
  assert.deepEqual(received[2].settings, { systemPrompt: payload.systemPrompt, styleName: payload.styleName });
});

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

test('上下文过期后重建一次，回答仍用同一题目和转写编号', async t => {
  let contexts = 0, answers = 0;
  const provider = await server(t, async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer personal-key');
    const bytes = await body(req);
    if (req.url === '/v1/answer-context') {
      contexts++;
      assert.deepEqual(JSON.parse(bytes), payload);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ contextId: 'ctx-' + contexts, ready: true }));
      return;
    }
    assert.equal(req.url, '/v1/answers/stream');
    answers++;
    const question = JSON.parse(bytes);
    assert.deepEqual(question, { question: 'MySQL 是什么？', contextId: 'ctx-' + contexts,
      question_id: 'same-question', request_id: 'asr123' });
    if (answers === 2) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: { code: 'answer_context_missing' } }));
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    const events = [{ type: 'queued', question: question.question }, { type: 'delta', delta: '关系型数据库' }, { type: 'done' }];
    const stream = Buffer.from(events.map(value => sse({ ...value, question_id: question.question_id })).join('').replaceAll('\n', '\r\n'));
    for (let i = 0; i < stream.length; i += 5) res.write(stream.subarray(i, i + 5));
    res.end();
  });
  const client = new ServerAnswers(), events = [], signal = new AbortController().signal;
  const ids = { question_id: 'same-question', request_id: 'asr123' };
  await client.answer(provider, payload, 'MySQL 是什么？', value => events.push(value), signal, ids);
  await client.answer(provider, payload, 'MySQL 是什么？', () => {}, signal, ids);
  assert.equal(contexts, 2); assert.equal(answers, 3);
  assert(events.some(event => event.delta === '关系型数据库'));
});

test('旧服务缺少新版回答路由时，复用正式入口的 HTTP 和 SSE 协议', async t => {
  const paths = [], questions = [], answers = [];
  const provider = await server(t, async (req, res) => {
    paths.push(req.url);
    const value = JSON.parse(await body(req));
    if (req.url === '/v1/answer-context') {
      res.setHeader('Content-Type', 'application/json');
      res.end('{"contextId":"ctx","ready":true}');
    } else if (req.url === '/v1/answers/stream') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"detail":"Not Found"}');
    } else {
      assert.equal(req.url, '/v1/answers');
      questions.push(value);
      res.setHeader('Content-Type', 'text/event-stream');
      res.end(sse({ type: 'delta', delta: value.question }) + sse({ type: 'done' }));
    }
  });
  const client = new ServerAnswers();
  for (const question of ['问题一', '问题二']) {
    await client.answer(provider, payload, question, event => {
      if (event.type === 'delta') answers.push(event.delta);
    }, new AbortController().signal, { question_id: 'local-id', request_id: 'asr-1' });
  }
  assert.deepEqual(paths, ['/v1/answer-context', '/v1/answers/stream', '/v1/answers', '/v1/answers']);
  assert.deepEqual(questions, [
    { question: '问题一', contextId: 'ctx' }, { question: '问题二', contextId: 'ctx' },
  ]);
  assert.deepEqual(answers, ['问题一', '问题二']);
});

test('取消一题不会中断共享的上下文上传', { timeout: 5000 }, async t => {
  let contextCount = 0;
  let releaseContext, notifyContext;
  const pending = new Promise(resolve => { releaseContext = resolve; });
  const loading = new Promise(resolve => { notifyContext = resolve; });
  const provider = await server(t, async (req, res) => {
    const data = JSON.parse(await body(req));
    if (req.url.endsWith('/answer-context')) {
      contextCount++;
      notifyContext();
      await pending;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"contextId":"ctx","ready":true}');
      return;
    }
    assert.equal(data.question_id, 'keep');
    res.setHeader('Content-Type', 'text/event-stream');
    res.end(sse({ type: 'done', question_id: 'keep' }));
  });
  const controller = new AbortController(), client = new ServerAnswers();
  const first = client.answer(provider, payload, '先取消', () => {}, controller.signal, { question_id: 'stop' });
  await loading;
  const second = client.answer(provider, payload, '继续回答', () => {}, new AbortController().signal, { question_id: 'keep' });
  controller.abort();
  releaseContext();
  await assert.rejects(first, /abort/i);
  await second;
  assert.equal(contextCount, 1);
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

test('收到开始事件后连接中断，客户端报告读流错误', async t => {
  let stream;
  const provider = await server(t, (_req, res) => {
    stream = res;
    res.setHeader('Content-Type', 'text/event-stream');
    res.write(sse({ type: 'start' }));
  });
  const response = await fetch(provider.baseUrl);
  await assert.rejects(readEvents(response, event => {
    assert.equal(event.type, 'start');
    stream.destroy();
  }), error => {
    assert.equal(error.code, 'answer_stream_interrupted');
    assert.equal(error.message, '回答流连接中断');
    assert(error.cause?.cause?.code);
    return true;
  });
});

test('主进程分别提交转写和回答，按题停止一条回答', { timeout: 10000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'answers-main-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const diagnosticsFile = path.join(root, 'diagnostics.json');
  let contextCount = 0, audioCount = 0;
  const active = new Map();
  let notifyStreams;
  const streamsOpened = new Promise(resolve => { notifyStreams = resolve; });
  const provider = await server(t, async (req, res) => {
    const requestBody = await body(req);
    const fixture = {
      '/v1/account/login': { token: 'ims_answers_test' },
      '/v1/account/me': { user_id: '00000000-0000-4000-8000-000000000002', created_at: '2026-01-01T00:00:00Z' },
      '/v1/account/balance': { gift_seconds: 600, paid_seconds: 0 },
      '/v1/interviews/start': { interview_session_id: 'answer-interview', last_heartbeat_seq: 0 },
      '/v1/interviews/answer-interview/end': { interview_session_id: 'answer-interview', ended_at: '2026-11-27T00:01:00Z', charged_seconds: 60 },
    }[req.url];
    if (fixture) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(fixture));
      return;
    }
    if (req.url === '/v1/account/logout') { res.writeHead(204).end(); return; }
    if (req.url.endsWith('answer-context')) {
      contextCount++;
      res.setHeader('Content-Type', 'application/json');
      res.end('{"contextId":"ctx","ready":true}');
      return;
    }
    if (req.url === '/v1/audio/transcriptions') {
      const id = ++audioCount === 1 ? 'one' : 'two';
      const wavStart = requestBody.indexOf(Buffer.from('RIFF'));
      assert(wavStart >= 0);
      assert.equal(requestBody.readUInt32LE(wavStart + 40), id === 'one' ? core.MAX_AUDIO_BYTES : 3200);
      assert(requestBody.includes(Buffer.from('name="question_id"')));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ text: 'Redis 缓存？', question_id: id, request_id: 'asr-' + id }));
      return;
    }
    assert.equal(req.url, '/v1/answers/stream');
    const data = JSON.parse(requestBody);
    assert.equal(data.request_id, 'asr-' + data.question_id);
    assert.equal(data.question, 'Redis 缓存？');
    res.setHeader('Content-Type', 'text/event-stream');
    res.write(sse({ type: 'queued', question: data.question, question_id: data.question_id, answer_request_id: 'answer-' + data.question_id }));
    active.set(data.question_id, res);
    if (active.size === 2) notifyStreams();
  });
  const config = { ...core.DEFAULT_CONFIG, asr: provider };
  await core.saveConfig(path.join(root, 'local-data/config.local.json'), config);
  const handlers = new Map(), events = []; let ready, window, cancelled, completed, reloads = 0;
  const stopped = new Promise(resolve => { cancelled = resolve; });
  const answered = new Promise(resolve => { completed = resolve; });
  class Window {
    constructor() {
      window = this;
      this.webContents = {
        setWindowOpenHandler() {}, on() {}, reload() { reloads++; },
        send(_channel, event) {
          events.push(event);
          if (event.type === 'cancelled') cancelled();
          if (event.type === 'done') completed();
        },
      };
    }
    once() {} on() {} isDestroyed() { return false; } isContentProtected() { return false; }
    getOpacity() { return 1; }
    async loadURL() {}
  }
  const electron = {
    app: { setName() {}, setPath() {}, requestSingleInstanceLock: () => true, on() {}, quit() {}, getVersion: () => 'test', whenReady: () => ({ then(action) { ready = Promise.resolve().then(action); return ready; } }) },
    BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) }, protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDisplayMediaRequestHandler() {} } }, Menu: { setApplicationMenu() {} },
    safeStorage: { async encryptStringAsync() { return Buffer.from('encrypted test session'); } },
    dialog: {
      async showSaveDialog() { return { filePath: diagnosticsFile }; },
      showErrorBox(_title, message) { throw new Error(message); },
    },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name.startsWith('./') ? require(`../src/${name.slice(2)}`) : require(name),
    __dirname: path.join(root, 'src'), URL, Response, fetch, AbortController, ArrayBuffer, Buffer, structuredClone, console: { log() {}, error() {} },
  });
  await ready;
  const event = { sender: window.webContents, senderFrame: { url: 'workbench://app/index.html' } };
  await assert.rejects(handlers.get('knowledge:get')(event), /请先登录校内账号/);
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(3200) }), /请先登录校内账号/);
  const login = await handlers.get('business:login')(event, { username: 'student', password: 'test-password' });
  assert.equal(login.business.username, 'student');
  await handlers.get('business:start')(event);
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(core.MAX_AUDIO_BYTES + 2) }), /5 分钟/);
  await assert.rejects(handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(3) }), /Int16 PCM/);
  for (const id of ['one', 'two']) {
    const result = await handlers.get('audio:transcribe')(event, { pcm: new ArrayBuffer(id === 'one' ? core.MAX_AUDIO_BYTES : 3200), id });
    assert.equal(result.text, 'Redis 缓存？');
    assert.equal(result.requestId, 'asr-' + id);
    await handlers.get('answer:start')(event, { question: result.text, id, requestId: result.requestId });
  }
  await streamsOpened;
  assert.equal(audioCount, 2); assert.equal(contextCount, 0);
  await handlers.get('answer:stop')(event, 'one');
  await stopped;
  assert.deepEqual(events.filter(item => item.type === 'cancelled').map(item => item.id), ['one']);
  assert.equal(active.get('two').destroyed, false);
  // The terminal event finishes this question even while the HTTP connection is still open.
  active.get('two').write(sse({ type: 'done', question_id: 'two' }));
  await answered;
  await handlers.get('diagnostics:export')(event);
  const diagnostic = JSON.parse(await fs.readFile(diagnosticsFile, 'utf8')).events.find(item => item.operation === 'answer:stream');
  assert.equal(diagnostic.status, 'ok');
  assert.equal(diagnostic.answerRequestId, 'answer-two');
  assert(diagnostic.totalMs >= diagnostic.queuedMs);
  assert.equal((await handlers.get('config:get')(event)).config.asr.hasKey, true);
  await handlers.get('business:end')(event);
  const history = await handlers.get('records:get')(event, 'answer-interview');
  assert.deepEqual(history.questions.map(({ id, status }) => [id, status]), [['one', 'cancelled'], ['two', 'done']]);
  await handlers.get('business:logout')(event);
  assert.equal(reloads, 1);
  assert.equal(await handlers.get('connection:get')(event), provider.baseUrl);
  assert.equal(handlers.has('connection:save'), false);
  assert.equal(handlers.has('config:save'), false);
  await assert.rejects(handlers.get('answer:start')(event, { question: '问题' }), /请先登录校内账号/);
});
