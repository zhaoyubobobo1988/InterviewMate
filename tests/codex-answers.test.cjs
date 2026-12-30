const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CodexAnswers } = require('../src/codex-answers.cjs');
const { CloudAnswers } = require('../src/cloud-answers.cjs');
const { LocalMaterials } = require('../src/local-materials.cjs');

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
    if (method === 'config/read') result.config = child.config ?? {};
    if (method === 'account/read') result.account = child.account;
    if (method === 'model/list') result.data = [
      { model: selected.model, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
      { model: 'second', isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }] },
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
    { model: 'test-model', isDefault: true, efforts: ['low'] }, { model: 'second', isDefault: false, efforts: ['low', 'max'] },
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

test('一键使用本机 Codex 采用账号可用的本机模型与推理强度，只保存所需字段，连接时不提问', async t => {
  const { cloud, codex, child, file, requests, notify } = await setup(t);
  child.config = { model: 'second', model_provider: 'openai', model_reasoning_effort: 'max', extra: 'private' };
  const status = await cloud.configure({ provider: 'codex', useLocalConfig: true });
  assert.deepEqual(status, { enabled: true, provider: 'codex', service: '本机 Codex', model: 'second', effort: 'max', remembered: false });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { provider: 'codex', model: 'second', effort: 'max' });
  assert.deepEqual(requests.find(r => r.method === 'config/read').params, { includeLayers: false });
  assert.equal(requests.some(r => r.method === 'thread/start' || r.method === 'turn/start'), false);

  const restored = new CloudAnswers(file, {}, undefined, codex);
  await restored.restore();
  assert.deepEqual(restored.status(), status);
  const next = once(child, 'turn');
  const reply = restored.answer(context, '测试', () => {}, new AbortController().signal);
  const [turn] = await next;
  assert.equal(requests.find(r => r.method === 'thread/start').params.model, 'second');
  assert.equal(turn.effort, 'max');
  notify('item/agentMessage/delta', turn.threadId, { delta: '已收到' });
  notify('turn/completed', turn.threadId, { turn: { status: 'completed' } });
  await reply;
});

test('未指定模型时读取默认模型，登录或配置不匹配时保留原选择，不静默切换', async t => {
  const { cloud, child, file } = await setup(t);
  const read = () => cloud.configure({ provider: 'codex', useLocalConfig: true });
  const initial = await read();
  assert.equal(initial.model, selected.model);
  child.config = { model: 'not-available' };
  await assert.rejects(read(), /可用模型/);
  child.config = { model: 'second', model_reasoning_effort: 'unknown' };
  await assert.rejects(read(), /推理强度/);
  child.config = { model_provider: 'custom' };
  await assert.rejects(read(), /其他服务商/);
  child.config = { model: 'second' };
  child.account = null;
  await assert.rejects(read(), /ChatGPT/);
  assert.deepEqual(cloud.status(), initial);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), selected);
});

test('Codex 手选推理强度只接受当前模型支持的值', async t => {
  const { cloud, file } = await setup(t);
  const manual = { provider: 'codex', model: 'second', effort: 'max' };
  await cloud.configure(manual);
  await assert.rejects(cloud.configure({ ...selected, effort: 'max' }), /推理强度/);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), manual);
});

test('原生会话只预读一次，按编号读所选原文，后续只补发两题之间的实际转写', async t => {
  const { cloud, file, requests, send, notify, child } = await setup(t);
  await cloud.configure(selected);
  const library = new LocalMaterials(file + '.materials', () => cloud.resetNative());
  await library.add([{ name: '姓名-简历.pdf', text: '角色'.repeat(80) + '项目代号青石' },
    { name: '私有.docx', text: '未授权正文' }]);
  await library.changeRole({ action: 'save', role: { name: '研发', names: ['姓名-简历.pdf'], profile: '后端', notes: '' } });
  const { activeId } = library.enable(true, 'native');
  const input = { ...context, ...library.questionContext(activeId), continuous: true };
  assert.equal(input.lookup, undefined);
  const emitted = [];
  const turns = [];
  const ask = end => cloud.answer({ ...input, speech, end }, speech[end].text, e => emitted.push(e), new AbortController().signal);
  const speech = [
    { speaker: 'interviewer', text: '介绍一下项目' },
    { speaker: 'candidate', text: '我补充一下，调度归我负责' },
    { speaker: 'interviewer', text: '那怎么设计的？' },
    { speaker: 'candidate', text: '尚未说出的新话题' },
  ];
  const next = once(child, 'turn');
  const prep = cloud.prepareNative(input);
  const [{ threadId }] = await next;
  const duplicate = cloud.prepareNative(input);
  const first = ask(0);
  const start = requests.find(r => r.method === 'thread/start').params;
  assert.equal(start.ephemeral, true);
  assert.deepEqual(start.dynamicTools.map(tool => tool.name), ['read_interview_files']);
  assert.deepEqual(start.environments, []);
  assert.doesNotMatch(JSON.stringify(requests), /未授权正文|姓名-简历|项目代号青石/);
  const read = args => {
    send({ id: 900, method: 'item/tool/call', params: { threadId, tool: 'read_interview_files', arguments: args } });
    return requests.at(-1).result.contentItems[0].text;
  };
  assert.match(read({ ids: [1], offset: 160 }), /项目代号青石/);
  assert.match(read({ ids: [1], find: '青石' }), /项目代号青石/);
  function finish(id, delta) {
    notify('item/agentMessage/delta', id, { delta });
    notify('turn/completed', id, { turn: { status: 'completed' } });
  }
  child.on('turn', params => {
    turns.push(params);
    finish(params.threadId, 'AI 示例内容');
  });
  finish(threadId, '已就绪');
  assert.deepEqual(await prep, { count: 1 });
  await Promise.all([first, duplicate]);
  await ask(2);
  assert.deepEqual(turns.map(x => x.threadId), [threadId, threadId]);
  assert.equal(requests.filter(r => r.method === 'thread/start').length, 1);
  const items = requests.filter(r => r.method === 'thread/inject_items');
  assert.equal(items.length, 2);
  assert.match(JSON.stringify(items[0]), /研发/);
  assert.match(JSON.stringify(items[1]), /候选人实际发言.*调度归我负责/);
  assert.doesNotMatch(JSON.stringify(turns[1]), /介绍一下项目|AI 示例内容|调度归我负责|项目代号青石/);
  assert.doesNotMatch(JSON.stringify(requests), /尚未说出|未授权正文|姓名-简历/);
  assert.deepEqual(emitted.map(e => e.type), ['start', 'delta', 'done', 'start', 'delta', 'done']);
  await ask(0);
  assert.notEqual(turns.at(-1).threadId, threadId);
  assert.equal(cloud.native.id, threadId);
  library.enable(false);
  assert.equal(requests.at(-1).params.threadId, threadId);
  assert.equal(requests.at(-1).method, 'thread/unsubscribe');
  assert.throws(input.documents, /资料设置已变更/);
});

test('原生会话无需知识库，关闭连续对话按单题隔离，清空和改模型释放原会话', async t => {
  const { cloud, requests, child, notify } = await setup(t);
  await cloud.configure(selected);
  child.on('turn', ({ threadId }) => {
    notify('item/agentMessage/delta', threadId, { delta: '回答' });
    notify('turn/completed', threadId, { turn: { status: 'completed' } });
  });
  const ask = continuous => cloud.answer({ ...context, retrieval: 'native', continuous },
    '什么是缓存？', () => {}, new AbortController().signal);
  await ask(false);
  await ask(false);
  await ask(true);
  await ask(true);
  cloud.resetNative();
  await ask(true);
  await cloud.configure({ ...selected, model: 'second' });
  assert.deepEqual(requests.filter(r => r.method === 'turn/start').map(r => r.params.threadId), ['1', '2', '3', '3', '4']);
  assert.equal(requests.filter(r => r.method === 'thread/unsubscribe').length, 4);
  assert.ok(requests.filter(r => r.method === 'thread/start').every(r => !r.params.dynamicTools.length));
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
  assert.deepEqual(start.dynamicTools, []);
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

test('Codex 只把额度和限流错误传给工作台暂停队列；不展示原始错误内容', async t => {
  const { cloud, child, notify } = await setup(t);
  await cloud.configure(selected);
  for (const [info, limited] of [
    ['usageLimitExceeded', true], ['rateLimitExceeded', true],
    [{ responseTooManyFailedAttempts: { httpStatusCode: 429 } }, true], ['serverOverloaded', false],
  ]) {
    const next = once(child, 'turn');
    const reply = cloud.answer(context, '说说你的经历', () => {}, new AbortController().signal);
    const [{ threadId }] = await next;
    const error = { codexErrorInfo: info, message: 'private details' };
    if (info === 'usageLimitExceeded') notify('error', threadId, { error, willRetry: false });
    notify('turn/completed', threadId, { turn: { status: 'failed', error: info === 'usageLimitExceeded' ? null : error } });
    await assert.rejects(reply, failure => {
      assert.equal(failure.code === 'CODEX_LIMIT', limited);
      assert.doesNotMatch(failure.message, /private/);
      return true;
    });
  }
});

test('自主检索只允许当前会话在提供的资料内查询一次，返回输入用量', async t => {
  const { codex, child, send, requests, notify } = await setup(t);
  const { buildSearch } = require('../src/material-search.cjs');
  const lookup = buildSearch([
    { id: 'F1-1', text: '无关的材料' },
    { id: 'F2-1', text: '图书借阅系统交付了 7 个模块' },
    { id: 'F3-1', text: '借阅管理' },
  ]);
  assert.deepEqual(lookup('不匹配'), []);
  assert.equal(lookup('图书借阅系统')[0].id, 'F2-1');
  const next = once(child, 'turn');
  let usage;
  const done = codex.answer(selected.model, '基于资料回答', '交付了几个模块？', () => {}, new AbortController().signal, {
    search: query => lookup(query)[0].text, onUsage: data => { usage = data; },
  });
  const [{ threadId }] = await next;
  const { dynamicTools } = requests.find(r => r.method === 'thread/start').params;
  assert.deepEqual(dynamicTools.map(tool => tool.name), ['search_knowledge']);
  const call = (id, thread, query) => {
    send({ id, method: 'item/tool/call', params: { threadId: thread, tool: 'search_knowledge', arguments: { query } } });
    return requests.at(-1);
  };
  assert.equal(call(70, 'unrelated', '图书').error.code, -32601);
  assert.equal(call(71, threadId, '').error.code, -32602);
  assert.equal(call(72, threadId, '借阅系统').result.contentItems[0].text, '图书借阅系统交付了 7 个模块');
  assert.equal(call(73, threadId, '图书').error.code, -32601);
  notify('thread/tokenUsage/updated', threadId, { tokenUsage: { total: { inputTokens: 111 } } });
  notify('item/agentMessage/delta', threadId, { delta: '7 个' });
  notify('turn/completed', threadId, { turn: { status: 'completed' } });
  await done;
  assert.equal(usage.inputTokens, 111);
});

test('本机智能检索先给出来源，只发送命中片段，不能把 P95 数据拿来回答 P99', async t => {
  const { cloud, child, notify, file, requests } = await setup(t);
  await cloud.configure(selected);
  const library = new LocalMaterials(file + '.docs');
  await library.add([
    { name: '不要发送此文件名.pdf', text: '## 第 3 页\n订单处理压测，响应 P95 从 7 秒降至 2 秒。\n## 隐私\n无关资料' },
    { name: '交谈.md', text: '项目代号是橘子，物流运输。' },
  ]);
  const enabled = library.enable(true, 'smart');
  const ask = async (question, dialogue = []) => {
    const events = [];
    const next = once(child, 'turn');
    const reply = cloud.answer({ ...context, ...library.questionContext(enabled.activeId), dialogue }, question, event => events.push(event), AbortSignal.timeout(2000));
    const [turn] = await next;
    assert.deepEqual(events.map(e => e.type), ['start', 'local-evidence']);
    assert.equal(requests.find(r => r.method === 'thread/start').params.dynamicTools.length, 0);
    const { threadId } = turn;
    notify('item/agentMessage/delta', threadId, { delta: '测试回答' });
    notify('turn/completed', threadId, { turn: { status: 'completed' } });
    await reply;
    assert.doesNotMatch(turn.input[0].text, /不要发送此文件名|无关资料|物流运输/);
    return { hits: events[1].hits, spoken: events[1].spoken, prompt: turn.input[0].text };
  };
  const hit = await ask('订单处理压测响应 P95 降至多少？');
  assert.equal(hit.hits.length, 1);
  assert.equal(hit.hits[0].heading, '第 3 页');
  assert.match(hit.hits[0].excerpt, /7 秒降至 2 秒/);
  assert.match(hit.prompt, /7 秒降至 2 秒/);
  const absent = await ask('订单处理压测响应 P99 降至多少？');
  assert.deepEqual(absent.hits, []);
  assert.doesNotMatch(absent.prompt, /P95/);
  const actual = [{ speaker: 'candidate', text: '我在这个项目里使用的代号是向日葵。' }];
  const spoken = await ask('你刚才说的项目代号是什么？', actual);
  assert.deepEqual(spoken.hits, []);
  assert.match(spoken.spoken.excerpt, /向日葵/);
  assert.match(spoken.prompt, /向日葵/);
  const twoProjects = [
    { speaker: 'candidate', text: '项目代号是向日葵。我负责的是订单模块。', recalled: true },
    { speaker: 'interviewer', text: '代号是星星吗？' },
    { speaker: 'candidate', text: '项目代号是荷花。' },
  ];
  const opening = await ask('面试一开始，你说的项目代号是什么？请只说代号。', twoProjects);
  assert.equal(opening.spoken.excerpt, '项目代号是向日葵。');
  assert.equal(opening.spoken.recalled, true);
  const latest = await ask('你刚才说的项目代号是什么？', twoProjects);
  assert.equal(latest.spoken.excerpt, '项目代号是荷花。');
});

test('本机检索按岗位限定，连续追问沿用对话主题，零命中也带核对过的画像和提醒', async t => {
  const { cloud, child, notify, requests, file } = await setup(t);
  await cloud.configure(selected);
  const library = new LocalMaterials(file + '.docs');
  await library.add([
    { name: 'a.md', text: '星港订单依赖 RabbitMQ 消息服务，故障时记录本地事务。' },
    { name: 'b.md', text: '星港订单的其他岗位机密。' },
    { name: 'c.md', text: '蓝鲸项目数据校验。' },
  ]);
  const role = { name: '后端', names: ['a.md', 'c.md'], profile: '负责后端', notes: '先给结论' };
  await library.changeRole({ action: 'save', role });
  const enabled = library.questionContext(library.enable(true, 'smart').activeId);
  const ask = async question => {
    const dialogue = [
      { speaker: 'interviewer', text: '星港订单是用什么消息服务？' },
      { speaker: 'candidate', text: 'RabbitMQ。' },
      { speaker: 'interviewer', text: '继续。' },
      { speaker: 'candidate', text: '负责异步处理。' },
    ];
    const next = once(child, 'turn'), events = [];
    const reply = cloud.answer({ ...context, ...enabled, dialogue }, question, event => events.push(event), AbortSignal.timeout(2000));
    const [{ threadId, input }] = await next;
    notify('item/agentMessage/delta', threadId, { delta: '测试回答' });
    notify('turn/completed', threadId, { turn: { status: 'completed' } });
    await reply;
    assert.equal(events[0].roleName, '后端');
    assert.match(input[0].text, /负责后端[\s\S]*先给结论/);
    assert.doesNotMatch(input[0].text, /其他岗位机密|a\.md/);
    assert.ok(input[0].text.endsWith(question));
    return events[1].hits.map(hit => hit.name);
  };
  assert.deepEqual(await ask('那如果它突然挂了怎么办？'), ['a.md']);
  assert.deepEqual(await ask('回到蓝鲸项目，讲讲数据校验。'), ['c.md']);
  assert.deepEqual(await ask('堆排序的时间复杂度？'), []);
  const threads = requests.filter(item => item.method === 'thread/start');
  assert.equal(threads.length, 3);
  assert.ok(threads.every(item => !item.params.dynamicTools.length && !item.params.baseInstructions.includes(role.profile)));
});

test('自主检索等待期间切换资料，旧工具调用不返回任何新旧正文', async t => {
  const { cloud, child, send, requests, file } = await setup(t);
  await cloud.configure(selected);
  const library = new LocalMaterials(file + '.docs');
  await library.add([{ name: '个人笔记', text: '旧的项目数据' }]);
  const next = once(child, 'turn');
  const active = library.enable(true, 'tool');
  const reply = cloud.answer({ ...context, ...library.questionContext(active.activeId) }, '我的项目是什么？', () => {}, AbortSignal.timeout(2000));
  const [{ threadId }] = await next;
  await library.add([{ name: '个人笔记', text: '更新后的工作经历' }]);
  library.enable(true, 'tool');
  send({ id: 177, method: 'item/tool/call', params: { threadId, tool: 'search_knowledge', arguments: { query: '项目数据' } } });
  await assert.rejects(reply, /资料设置已变更/);
  assert.equal(requests.find(r => r.id === 177).error.code, -32603);
  assert.doesNotMatch(JSON.stringify(requests), /旧的项目数据|更新后的工作经历/);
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
