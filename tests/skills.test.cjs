const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const vm = require('node:vm');
const core = require('../src/core.cjs');

test('旧配置保留自定义规则，风格选择可持久化，未知风格显式报错', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-skills-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacy = structuredClone(core.DEFAULT_CONFIG);
  delete legacy.practice.answerSkill;
  legacy.practice.systemPrompt = '原有的自定义回答要求';
  const config = core.validateConfig(legacy);
  assert.equal(config.practice.answerSkill, 'custom');
  assert.equal(core.resolveSystemPrompt(config.practice), legacy.practice.systemPrompt);
  config.practice.answerSkill = 'interview';
  await core.saveConfig(path.join(root, 'config.json'), config);
  const loaded = await core.loadConfig(path.join(root, 'config.json'));
  assert.equal(loaded.practice.answerSkill, 'interview');
  assert.equal(loaded.practice.systemPrompt, legacy.practice.systemPrompt);
  assert.equal(core.resolveSystemPrompt(loaded.practice), core.ANSWER_SKILLS.find(skill => skill.id === 'interview').prompt);
  config.practice.answerSkill = 'nonexistent';
  assert.throws(() => core.validateConfig(config), /有效的回答风格/);
});

test('实际主进程 Skill IPC 只改风格，四种内置与自定义规则真实进入 HTTP 请求', { timeout: 10000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-skills-ipc-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const submitted = [];
  const server = http.createServer(async (request, response) => {
    const chunks = []; for await (const part of request) chunks.push(part);
    submitted.push({ route: request.url, auth: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    response.setHeader('Content-Type', 'text/event-stream');
    response.end('data: {"choices":[{"delta":{"content":"测试答案"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const initial = structuredClone(core.DEFAULT_CONFIG);
  initial.asr = { baseUrl: 'http://127.0.0.1:18085/v1', model: 'asr-test', apiKey: 'asr-test-key', hotwords: '' };
  initial.ai = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'ai-test', apiKey: 'ai-test-key' };
  initial.practice.systemPrompt = '用户自己的规则';
  const file = path.join(root, 'local-data/config.local.json');
  await core.saveConfig(file, initial);
  const handlers = new Map(), events = [];
  let ready, window, finish;
  class Window {
    constructor() {
      window = this;
      this.webContents = {
        setWindowOpenHandler() {}, on() {},
        send(_channel, value) { events.push(value); if (value.type === 'done' || value.type === 'error') finish(value); },
      };
    }
    once() {} on() {} isDestroyed() { return false; } async loadURL() {}
  }
  const electron = {
    app: { setName() {}, setPath() {}, on() {}, getVersion: () => 'test', quit() {}, whenReady: () => ({ then(action) { ready = Promise.resolve().then(action); return ready; } }) },
    BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} }, net: {}, desktopCapturer: {}, Menu: { setApplicationMenu() {} },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDisplayMediaRequestHandler() {} } },
    dialog: { showErrorBox(_title, message) { throw new Error(message); } },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === './core.cjs' ? core : name === './knowledge.cjs' ? require('../src/knowledge.cjs') : require(name),
    __dirname: path.join(root, 'src'), URL, Response, AbortController, console: { log() {}, error() {} },
  });
  await ready;
  const event = { sender: window.webContents, senderFrame: { url: 'workbench://app/index.html' } };
  const catalog = await handlers.get('config:get')(event);
  assert.equal(catalog.answerSkills.length, 5);
  for (const skill of core.ANSWER_SKILLS) {
    const practice = await handlers.get('skills:save')(event, { answerSkill: skill.id, systemPrompt: initial.practice.systemPrompt });
    assert.equal(practice.answerSkill, skill.id);
    const saved = await core.loadConfig(file);
    assert.deepEqual(saved.asr, initial.asr);
    assert.deepEqual(saved.ai, initial.ai);
    assert.equal(saved.practice.silenceMs, initial.practice.silenceMs);
    assert.equal(saved.practice.threshold, initial.practice.threshold);
    assert.equal(saved.practice.autoAsk, initial.practice.autoAsk);
    assert.equal(saved.practice.systemPrompt, initial.practice.systemPrompt);
    const done = new Promise(resolve => { finish = resolve; });
    await handlers.get('answer:start')(event, { question: 'Redis 的了解' });
    assert.equal((await done).type, 'done');
    await new Promise(resolve => setImmediate(resolve));
    const request = submitted.at(-1);
    assert.equal(request.route, '/v1/chat/completions');
    assert.equal(request.auth, 'Bearer ai-test-key');
    assert.equal(request.body.messages[0].role, 'system');
    assert.equal(request.body.messages[0].content, skill.id === 'custom' ? initial.practice.systemPrompt : skill.prompt);
    assert.equal(request.body.messages[1].content, 'Redis 的了解');
  }
  assert.equal(new Set(submitted.map(request => request.body.messages[0].content)).size, 5);
  assert.equal(events.filter(event => event.type === 'done').length, 5);
  await assert.rejects(handlers.get('skills:save')(event, { answerSkill: 'invalid', systemPrompt: '' }), /有效的回答风格/);
  assert.equal((await core.loadConfig(file)).practice.answerSkill, 'custom');
});
