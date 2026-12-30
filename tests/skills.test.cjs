const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const vm = require('node:vm');
const core = require('../src/core.cjs');
const { LOCAL_ANSWER_SKILLS, resolveSystemPrompt } = require('../src/answer-skills.cjs');

test('本机口述和简短直答先给可用结论，保留自定义、专用格式和校园版风格', () => {
  for (const answerSkill of ['interview', 'concise']) {
    const prompt = resolveSystemPrompt({ answerSkill }, LOCAL_ANSWER_SKILLS);
    assert.match(prompt, /第一句单独成段.*关键动作、数字或判断/);
    assert.match(prompt, /只报结果、只写代码或指定格式/);
    assert.doesNotMatch(core.resolveSystemPrompt({ answerSkill }), /前 16 个字/);
  }
  for (const answerSkill of ['explain', 'answer-notes', 'custom']) {
    const practice = { answerSkill, systemPrompt: '仅输出两行。' };
    assert.equal(resolveSystemPrompt(practice, LOCAL_ANSWER_SKILLS), core.resolveSystemPrompt(practice));
  }
});

test('内置风格保留各自的表达特点，个人事实规则由服务端提供', () => {
  const expected = {
    interview: ['200–350', '2–4', '口语', '排查题', '代码题'],
    concise: ['80–150', '1–2', '第一句', '两三个'],
    explain: ['450–700', '机制', '例子', '边界', '成因'],
    'answer-notes': ['作答示范：', '补充提示：', '180–280', '300–450', '易错点'],
  };
  for (const [id, markers] of Object.entries(expected)) {
    const prompt = core.resolveSystemPrompt({ answerSkill: id });
    for (const part of markers) assert.ok(prompt.includes(part), id + ': ' + part);
    assert.doesNotMatch(prompt, /【共同要求】|不得编造|不要编造|禁止虚构|缺少决定答案的个人事实|先确认事实|先问一个/);
  }
  const custom = '请用三条要点，以产品经理的口吻回答。';
  assert.equal(core.resolveSystemPrompt({ answerSkill: 'custom', systemPrompt: custom }), custom);
});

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
    const fixture = {
      '/v1/account/login': { token: 'ims_skill_test' },
      '/v1/account/me': { user_id: '00000000-0000-4000-8000-000000000001', created_at: '2026-01-01T00:00:00Z' },
      '/v1/account/balance': { gift_seconds: 600, paid_seconds: 0 },
      '/v1/interviews/start': { interview_session_id: 'skill-interview', last_heartbeat_seq: 0 },
    }[request.url];
    if (fixture) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(fixture));
      return;
    }
    submitted.push({ route: request.url, auth: request.headers.authorization, interview: request.headers['x-interview-session-id'], body: JSON.parse(Buffer.concat(chunks)) });
    response.setHeader('Content-Type', 'text/event-stream');
    const questionId = submitted.at(-1).body.question_id;
    const events = [{ type: 'delta', delta: '测试答案' }, { type: 'done' }];
    response.end(events.map(event => 'data: ' + JSON.stringify({ ...event, question_id: questionId }) + '\n\n').join(''));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const initial = structuredClone(core.DEFAULT_CONFIG);
  initial.asr = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'asr-test', apiKey: 'personal-test-key', hotwords: '' };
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
    once() {} on() {} isDestroyed() { return false; } isContentProtected() { return false; }
    getOpacity() { return 1; }
    async loadURL() {}
  }
  const electron = {
    app: { setName() {}, setPath() {}, requestSingleInstanceLock: () => true, on() {}, getVersion: () => 'test', quit() {}, whenReady: () => ({ then(action) { ready = Promise.resolve().then(action); return ready; } }) },
    BrowserWindow: Window, ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} }, net: {}, desktopCapturer: {}, Menu: { setApplicationMenu() {} },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDisplayMediaRequestHandler() {} } },
    safeStorage: { async encryptStringAsync() { return Buffer.from('encrypted test session'); } },
    dialog: { showErrorBox(_title, message) { throw new Error(message); } },
  };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../src/main.cjs'), 'utf8'), {
    require(name) {
      if (name === 'electron') return electron;
      if (name === './campus-connection.cjs') return { loadCampusConnection: async () => ({ baseUrl: initial.asr.baseUrl, fetch }) };
      return name.startsWith('./') ? require('../src/' + name.slice(2)) : require(name);
    },
    __dirname: path.join(root, 'src'), URL, Response, fetch, AbortController, structuredClone, console: { log() {}, error() {} },
  });
  await ready;
  const event = { sender: window.webContents, senderFrame: { url: 'workbench://app/index.html' } };
  await assert.rejects(handlers.get('config:get')(event), /请先登录校内账号/);
  const login = await handlers.get('business:login')(event, { username: 'student', password: 'test-password' });
  assert.equal(login.business.username, 'student');
  await handlers.get('business:start')(event);
  const catalog = await handlers.get('config:get')(event);
  assert.equal(catalog.answerSkills.length, 5);
  assert.equal(catalog.interviewLanguages.length, 30);
  const updated = await handlers.get('skills:save')(event, {
    answerSkill: 'interview', systemPrompt: initial.practice.systemPrompt, hotwords: 'PLC，plc\n有限元', autoAsk: true,
  });
  assert.equal(updated.hotwords, 'PLC\n有限元');
  assert.equal(updated.autoAsk, true);
  for (const skill of core.ANSWER_SKILLS) {
    const practice = await handlers.get('skills:save')(event, { answerSkill: skill.id, systemPrompt: initial.practice.systemPrompt });
    assert.equal(practice.answerSkill, skill.id);
    assert.equal(practice.hotwords, 'PLC\n有限元');
    const saved = await core.loadConfig(file);
    assert.deepEqual(saved.asr, initial.asr);
    assert.equal(saved.practice.silenceMs, initial.practice.silenceMs);
    assert.equal(saved.practice.threshold, initial.practice.threshold);
    assert.equal(saved.practice.autoAsk, initial.practice.autoAsk);
    assert.equal(saved.practice.systemPrompt, initial.practice.systemPrompt);
    const done = new Promise(resolve => { finish = resolve; });
    await handlers.get('answer:start')(event, { question: 'Redis 的了解', id: skill.id });
    assert.equal((await done).type, 'done');
    await new Promise(resolve => setImmediate(resolve));
    const request = submitted.at(-1);
    assert.equal(request.route, '/v1/answers/stream');
    assert.equal(request.auth, 'Bearer ims_skill_test');
    assert.equal(request.interview, 'skill-interview');
    assert.deepEqual(request.body, { question: 'Redis 的了解', question_id: skill.id, settings: {
      systemPrompt: skill.id === 'custom' ? initial.practice.systemPrompt : skill.prompt, styleName: skill.name,
    } });
  }
  assert.equal(new Set(submitted.map(request => request.body.settings.systemPrompt)).size, 5);
  assert.equal(events.filter(event => event.type === 'done').length, 5);
  const custom = '只用中文回答。' + '细'.repeat(11993);
  await handlers.get('skills:save')(event, { answerSkill: 'custom', systemPrompt: custom });
  const done = new Promise(resolve => { finish = resolve; });
  await handlers.get('answer:start')(event, { question: 'How?', id: 'custom-en', language: 'en', chinese: true });
  assert.equal((await done).type, 'done');
  assert.deepEqual(submitted.at(-1).body.settings, {
    styleName: '自定义 · 先[Q]外语原话中文意译，逐行交替[A]主答[Z]中译 · 用英语（English）作答 · 逐句中文对照', systemPrompt: custom,
  });
  assert.equal((await core.loadConfig(file)).practice.systemPrompt, initial.practice.systemPrompt);
  await assert.rejects(handlers.get('skills:save')(event, { answerSkill: 'invalid', systemPrompt: '' }), /有效的回答风格/);
  await assert.rejects(handlers.get('skills:save')(event, { answerSkill: 'interview', systemPrompt: '', hotwords: false }), /识别热词/);
  const preferences = JSON.parse(await fs.readFile(path.join(root, 'local-data', 'account-preferences.json'), 'utf8'));
  const [personal] = Object.values(preferences);
  assert.equal(personal.practice.answerSkill, 'custom');
  assert.equal(personal.practice.systemPrompt, custom);
  assert.equal('language' in personal.practice, false);
  assert.equal(personal.hotwords, 'PLC\n有限元');
  assert.equal(personal.practice.autoAsk, true);
});
