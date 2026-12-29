const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CodexAnswers } = require('../src/codex-answers.cjs');
const { CloudAnswers } = require('../src/cloud-answers.cjs');

const selected = { provider: 'codex', model: 'test-model' };
const context = { systemPrompt: '面试模拟', styleName: '简洁' };

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-codex-'));
  const file = path.join(root, 'cloud.local.json');
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), account: { type: 'chatgpt', email: 'private' },
  });
  const requests = [];
  const send = data => child.stdout.write(JSON.stringify(data) + '\n');
  const notify = (method, threadId, params) => send({ method, params: { threadId, ...params } });
  let sequence = 0;
  child.stdin.on('data', bytes => {
    const request = JSON.parse(bytes);
    requests.push(request);
    const { id, method, params } = request;
    if (!method || !id) return;
    let result = {};
    if (method === 'account/read') result.account = child.account;
    if (method === 'model/list') result.data = [
      { model: selected.model, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
      { model: 'second', isDefault: false, supportedReasoningEfforts: [] },
    ];
    if (method === 'thread/start') {
      result = { thread: { id: String(++sequence) }, model: params.model, modelProvider: 'openai' };
    }
    if (method === 'turn/start') {
      result.turn = { id: 'turn-' + params.threadId };
      child.emit('turn', params);
    }
    send({ id, result });
  });
  const codex = new CodexAnswers(root, async () => child);
  const cloud = new CloudAnswers(file, {}, () => assert.fail('不应向 DeepSeek 发送请求'), codex);
  t.after(async () => {
    codex.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { cloud, codex, child, file, send, notify, requests };
}

test('Codex 仅接受 ChatGPT 登录及可用模型，配置只保存服务和模型，恢复时不启动进程', async t => {
  const { cloud, codex, child, file, requests } = await setup(t);
  child.account = { type: 'apiKey' };
  await assert.rejects(codex.listModels(), /ChatGPT/);
  child.account = { type: 'chatgpt', email: 'private' };
  assert.deepEqual(await codex.listModels(), [
    { model: 'test-model', isDefault: true }, { model: 'second', isDefault: false },
  ]);
  await assert.rejects(cloud.configure({ provider: 'codex', model: '--unavailable' }), /可用模型/);
  assert.equal(cloud.status().enabled, false);
  const status = await cloud.configure({ ...selected, apiKey: 'unused', remember: true });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), selected);
  const count = requests.length;
  const restored = new CloudAnswers(file, {}, undefined, codex);
  await restored.restore();
  assert.deepEqual(restored.status(), status);
  assert.equal(requests.length, count);
  await restored.configure(null);
  assert.equal(restored.status().enabled, false);
  await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
});

test('Codex 每题隔离，双路前文与 Markdown 随题发送，只透传回答正文', async t => {
  const { cloud, child, notify, requests, send } = await setup(t);
  await cloud.configure(selected);
  const events = [];
  const next = once(child, 'turn');
  const reply = cloud.answer({
    ...context, materials: ['# 案例'], dialogue: [{ speaker: 'candidate', text: '项目名向日葵' }],
  }, '项目叫什么？', event => events.push(event), new AbortController().signal);
  const [turn] = await next;
  const start = requests.find(request => request.method === 'thread/start').params;
  assert.equal(start.ephemeral, true);
  assert.equal(start.isolatedDynamicTools, true);
  assert.deepEqual(start.environments, []);
  assert.equal(start.modelProvider, 'openai');
  assert.equal(start.model, selected.model);
  assert.match(start.baseInstructions, /不回答候选人的提问/);
  assert.equal(turn.effort, 'low');
  assert.match(turn.input[0].text, /# 案例[\s\S]+候选人实际发言 "项目名向日葵"[\s\S]+本次问题\n项目叫什么？/);
  const thread = turn.threadId;
  send({ id: 99, method: 'item/commandExecution/requestApproval', params: { threadId: thread } });
  assert.equal(requests.at(-1).error.code, -32601);
  notify('item/started', thread, { item: { type: 'agentMessage', phase: 'commentary' } });
  notify('item/agentMessage/delta', thread, { delta: '分析' });
  notify('item/started', thread, { item: { type: 'agentMessage', phase: 'final_answer' } });
  notify('item/agentMessage/delta', thread, { delta: '向日葵' });
  notify('turn/completed', thread, { turn: { status: 'completed' } });
  await reply;
  assert.deepEqual(events.map(e => e.type), ['start', 'delta', 'done']);
  assert.equal(events[1].delta, '向日葵');
  assert.equal(requests.at(-1).method, 'thread/unsubscribe');
});

test('并行 Codex 回答可单独停止，其他题继续，进程退出时不重发', async t => {
  const { cloud, child, notify, requests } = await setup(t);
  await cloud.configure(selected);
  const controller = new AbortController();
  const firstStarted = once(child, 'turn');
  const first = cloud.answer(context, '一', () => {}, controller.signal);
  const [a] = await firstStarted;
  const secondStarted = once(child, 'turn');
  const events = [];
  const second = cloud.answer(context, '二', e => events.push(e), new AbortController().signal);
  const [b] = await secondStarted;
  assert.notEqual(a.threadId, b.threadId);
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(requests.find(r => r.method === 'turn/interrupt').params,
    { threadId: a.threadId, turnId: 'turn-' + a.threadId });
  notify('item/agentMessage/delta', a.threadId, { delta: '迟到的内容' });
  notify('item/agentMessage/delta', b.threadId, { delta: '第二题' });
  notify('turn/completed', b.threadId, { turn: { status: 'completed' } });
  await second;
  assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.delta), ['第二题']);
  const lastStarted = once(child, 'turn');
  const last = cloud.answer(context, '三', () => {}, new AbortController().signal);
  await lastStarted;
  child.emit('exit', 1);
  await assert.rejects(last, /断开/);
  assert.equal(requests.filter(r => r.method === 'turn/start').length, 3);
  assert.equal(requests.filter(r => r.method === 'initialize').length, 1);
});
