const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

const { randomUUID } = require('node:crypto');

async function workspace(workbench = {}, standalone = false) {
  const elements = new Map();
  const scheduledIntervals = [];
  function element(tagName = '') {
    return {
      tagName, attributes: {}, dataset: {}, style: { setProperty(name, value) { this[name] = value; } }, children: [], checked: false,
      focus() {},
      querySelector() { return null; },
      hidePopover() {},
      pause() {},
      removeAttribute(name) { delete this.attributes[name]; },
      setAttribute(name, value) { this.attributes[name] = value; },
      classList: { add() {}, remove() {}, toggle() {} },
      get firstElementChild() { return this.children[0]; },
      get options() { return this.children; },
      getBoundingClientRect() { return { top: 0 }; },
      set id(value) { this._id = value; elements.set(value, this); },
      get id() { return this._id; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children = this.children.filter(item => item !== child).concat(child); },
      replaceChildren(...children) { this.children = children; },
      prepend(child) { this.children.unshift(child); },
      remove() {},
    };
  }
  const context = {
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    window: { location: { search: standalone ? '?standalone' : '' }, workbench: {
      onAnswer() {}, onBusinessState() {}, onRecordWarning() {}, onModelProgress() {}, restoreAccount: () => new Promise(() => {}),
      getConfig: () => new Promise(() => {}),
      listLedger: async () => ({ entries: [] }), ...workbench } },
    document: {
      getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      querySelectorAll: () => [], createElement: element,
    },
    Int16Array, Math, URL, Blob, AbortController, performance, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref(), crypto: { randomUUID },
    setInterval: callback => scheduledIntervals.push(callback),
  };
  vm.createContext(context);
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/knowledge.js'), 'utf8'), context);
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/materials.js'), 'utf8'), context);
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/local-history.js'), 'utf8'), context);
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  // 使用真实收集/停止逻辑，只替换测试环境没有的硬件音源。
  context.window.AudioCapture = class extends context.window.AudioCapture { async start() {} };
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/renderer.js'), 'utf8'), context);
  return { context, elements, scheduledIntervals };
}

test('一键自测同时打开两路，零电平和空闲回环均可结束，不启动面试或分段', async t => {
  const { context, elements } = await workspace();
  const opened = [], stopped = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.window.AudioCapture = class extends context.window.AudioCapture {
    async start(source, deviceId) {
      opened.push(source);
      this.source = source;
      assert.equal(this.recording, false);
      if (source === 'microphone') { assert.equal(deviceId, 'selected-mic'); this.onFrame(0, 3200); }
    }
    async stop(options) { assert.equal(options.flush, false); stopped.push(this.source); await super.stop(options); }
  };
  vm.runInContext("config = {practice:{}}; showBusiness({username:'student'})", context);
  context.document.getElementById('microphone-device').value = 'selected-mic';
  const checking = elements.get('workspace-audio-check').onclick();
  assert.deepEqual(opened, ['system', 'microphone']);
  assert.equal(elements.get('microphone-device').disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3000);
  await checking;
  assert.equal(elements.get('microphone-test-status').textContent, '已就绪 · 当前安静');
  assert.equal(elements.get('microphone-level').textContent, '−∞ dBFS');
  assert.equal(elements.get('system-test-status').textContent, '通道已打开 · 暂无音频帧');
  assert.equal(elements.get('system-level').textContent, '— dBFS');
  assert.deepEqual(stopped.sort(), ['microphone', 'system']);
  assert.equal(elements.get('microphone-device').disabled, false);
  assert.equal(elements.has('segment-count'), false);
});

test('单路拒绝权限不影响另一路真实电平、波形和峰值', async t => {
  const { context, elements } = await workspace();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  context.setTimeout = setTimeout;
  context.clearTimeout = clearTimeout;
  context.window.AudioCapture = class extends context.window.AudioCapture {
    async start(source) {
      if (source === 'microphone') throw new DOMException('Denied', 'NotAllowedError');
      this.onFrame(0.1, 3200);
      this.onFrame(0, 3200);
    }
  };
  vm.runInContext("config = {practice:{}}; showBusiness({username:'student'})", context);
  const checking = elements.get('test-audio').onclick();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(3000);
  await checking;
  assert.match(elements.get('microphone-test-status').textContent, /权限/);
  assert.equal(elements.get('system-test-status').textContent, '已就绪 · 检测到声音');
  assert.equal(elements.get('system-level').textContent, '-20 dBFS');
  assert.ok(parseFloat(elements.get('system-wave').children.at(-2).style.height) > 0);
  assert.equal(elements.get('system-wave').children.at(-1).style.height, '0%');
  assert.match(elements.get('audio-check-summary').textContent, /1\/2/);
});

test('离开设置立即取消，随后返回的麦克风、回环和屏幕轨道均已释放', async () => {
  const { context, elements } = await workspace();
  const permissions = [], released = [];
  const request = () => new Promise(resolve => permissions.push(resolve));
  context.navigator = { mediaDevices: { getDisplayMedia: request, getUserMedia: request } };
  context.window.AudioCapture = Object.getPrototypeOf(context.window.AudioCapture);
  vm.runInContext("config = {practice:{}}; showBusiness({username:'student'})", context);
  const checking = elements.get('test-audio').onclick();
  vm.runInContext("showView('workspace')", context);
  await checking;
  assert.equal(elements.get('test-audio').disabled, false);
  assert.match(elements.get('audio-check-summary').textContent, /已停止/);
  for (const [i, grant] of permissions.entries()) {
    const tracks = (i === 0 ? ['screen', 'loopback'] : ['microphone']).map(name => ({ stop: () => released.push(name) }));
    grant({ getTracks: () => tracks });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(released, ['screen', 'loopback', 'microphone']);
});

test('已配置个人密钥时仍须先验证校内账号，验证前隐藏侧栏和内部页面', async () => {
  let configReads = 0;
  const { context, elements } = await workspace({
    async restoreAccount() { return { business: {} }; },
    async getConfig() { configReads++; },
  });
  vm.runInContext('config = { asr: { ready: true } }', context);
  await vm.runInContext('restoreCampusAccess()', context);
  assert.equal(elements.get('campus-access').hidden, false);
  assert.equal(elements.get('campus-form').hidden, false);
  assert.equal(elements.get('sidebar').hidden, true);
  assert.equal(elements.get('workbench-main').hidden, true);
  assert.equal(vm.runInContext("showView('interview-history')", context), false);
  assert.equal(elements.get('workbench-main').hidden, true);
  assert.equal(configReads, 0);
});

test('开始面试后立即切到知识库，开场完成不抢回工作台', async () => {
  const opening = Promise.withResolvers();
  const { context, elements } = await workspace({ startInterview: () => opening.promise }, true);
  const views = [{ id: 'workspace' }, { id: 'local-knowledge' }];
  context.document.querySelectorAll = selector => selector === '.view' ? views : [];
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500}}; workspaceServices={asr:true}; showBusiness({local:true}); showView('workspace')");
  const started = elements.get('capture').onclick();
  run("showView('knowledge')");
  opening.resolve({ local: true, interview: { interview_session_id: 'nav' } });
  await started;
  assert.equal(run('captureBusy'), true);
  assert.equal(views[0].hidden, true);
  assert.equal(views[1].hidden, false);
  await run('stopCapture()');
});

test('工作台按钮独立于自动提问：预先开启、采音中提交、继续自动分段和停止后复位', async () => {
  const { context, elements } = await workspace({ async transcribe() { return { text: '', elapsedMs: 1 }; } });
  vm.runInContext("config = {practice: {threshold: 0.015, silenceMs: 500}, asr: {ready: false}}; showBusiness({username:'student', interview:{}})", context);
  context.document.getElementById('source').value = 'microphone';
  elements.get('long-audio').onclick();
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'true');
  assert.equal(context.document.getElementById('auto-ask').checked, false);
  await elements.get('capture').onclick();
  assert.equal(elements.get('capture-label').textContent, '暂停采音');
  vm.runInContext('for (let i = 0; i < 400; i++) capture.segmenter.push(new Int16Array(1600), i % 100 < 10 ? 0.1 : 0)', context);
  assert.equal(elements.has('segment-count'), false, '关闭自动提问也不影响长音频持续收集');
  elements.get('long-audio').onclick();
  assert.equal(elements.get('segment-count').textContent, 1);
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'false');
  assert.equal(elements.get('capture-label').textContent, '暂停采音', '手动提交不停止后续采音');
  vm.runInContext('for (let i = 0; i < 8; i++) capture.segmenter.push(new Int16Array(1600), i < 3 ? 0.1 : 0)', context);
  assert.equal(elements.get('segment-count').textContent, 2);
  elements.get('long-audio').onclick();
  vm.runInContext('for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)', context);
  await elements.get('capture').onclick();
  assert.equal(elements.get('segment-count').textContent, 3);
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'false');
  assert.equal(elements.get('capture-label').textContent, '继续采音');
  assert.equal(elements.get('segmentation-mode').textContent, '按停顿分句');
});

async function pressG(context, overrides = {}) {
  let handled = false;
  await context.window.onkeydown({
    key: 'g', code: 'KeyG', target: context.document.getElementById('workspace'),
    preventDefault() { handled = true; }, ...overrides,
  });
  return handled;
}

test('本机按 G 开场并跨停顿收集，再按 G 停止并整段提问，下一段复用本场', async () => {
  const submitted = [], questions = [];
  let starts = 0;
  const { context, elements } = await workspace({
    async startInterview() {
      starts++;
      return { local: true, interview: { interview_session_id: 'scene' } };
    },
    async transcribe(pcm) { submitted.push(pcm.byteLength); return { text: '完整问题', elapsedMs: 1 }; },
    async ask(text) { questions.push(text); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config = {practice:{threshold:0.015, silenceMs:500, answerSkill:'test'}}; answerSkills=[{id:'test', name:'测试'}];" +
    "workspaceServices={asr:true}; showBusiness({local:true}); cloudEnabled=true; $('auto-ask').checked=true");
  await run("selectInterviewMode('microphone')");
  assert.equal(await pressG(context), true);
  assert.equal(starts, 1);
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'true');
  assert.equal(await pressG(context, { repeat: true }), false);
  run('for (let i=0; i<350; i++) capture.segmenter.push(new Int16Array(1600), i%100<4 ? 0.1 : 0)');
  assert.equal(elements.has('segment-count'), false);
  assert.equal(await pressG(context, { key: 'G' }), true);
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(submitted, [350 * 3200]);
  assert.deepEqual(questions, ['完整问题']);
  assert.equal(run('captureBusy'), false);
  assert.equal(elements.get('capture-label').textContent, '继续采音');
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'false');
  await pressG(context);
  assert.equal(starts, 1);
  assert.equal(run('capture.segmenter.longAudioMode'), true);
  await elements.get('long-audio').onclick();
  assert.equal(run('captureBusy'), false);
  assert.equal(submitted.length, 1, '空录音不提交');
});

test('自动采音中按 G 保留当前语音，停止后可用原采音按钮恢复按停顿分句', async () => {
  const submitted = [];
  const { context, elements } = await workspace({
    async transcribe(pcm) { submitted.push(pcm.byteLength); return { text: '', elapsedMs: 1 }; },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500}}; workspaceServices={asr:true}; showBusiness({local:true,interview:{interview_session_id:'a'}})");
  await run("selectInterviewMode('microphone')");
  await elements.get('capture').onclick();
  run('for (let i=0; i<3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)');
  await pressG(context);
  run('for (let i=0; i<12; i++) capture.segmenter.push(new Int16Array(1600), i<9 ? 0 : 0.1)');
  assert.equal(elements.has('segment-count'), false);
  await pressG(context);
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(submitted, [15 * 3200]);
  await elements.get('capture').onclick();
  assert.equal(run('capture.segmenter.longAudioMode'), false);
  await elements.get('capture').onclick();
});

function frames(segmenter, n, speech = false) {
  for (let i = 0; i < n; i++) segmenter.push(new Int16Array(1600), speech ? 0.1 : 0);
}

test('Smart Turn 复用预转写，预测只看最后 8 秒，接着说话或停止后不采用旧结果', async () => {
  const { context } = await workspace({}, true);
  const events = [], previews = [], predictions = [];
  const segmenter = new context.window.SpeechSegmenter({
    threshold: 0.015, silenceMs: 1200, maxFrames: 3000,
    onPreview: pcm => previews.push(pcm),
    predictTurn: pcm => {
      const task = Promise.withResolvers();
      predictions.push({ pcm, task });
      return task.promise;
    },
    onTurnError: error => assert.fail(error),
  }, (pcm, pause) => events.push({ pcm, pause }));
  frames(segmenter, 90, true);
  frames(segmenter, 4);
  assert.equal(predictions[0].pcm.byteLength, 8 * 32000);
  frames(segmenter, 3, true);
  frames(segmenter, 4);
  predictions[0].task.resolve(0.99);
  await Promise.resolve();
  frames(segmenter, 4);
  assert.equal(events.length, 0);
  predictions[1].task.resolve(0.1);
  await Promise.resolve();
  frames(segmenter, 9);
  assert.equal(events.length, 0);
  frames(segmenter, 1);
  assert.equal(events[0].pause, 1800);
  assert.equal(events[0].pcm, previews[1]);
  frames(segmenter, 3, true);
  frames(segmenter, 12);
  assert.equal(events[1].pause, 1200, '预测太晚时保留原有断句上限');
  predictions[2].task.resolve(0.15);
  await Promise.resolve();
  frames(segmenter, 4, true);
  frames(segmenter, 4);
  predictions[3].task.resolve(0.95);
  await Promise.resolve();
  frames(segmenter, 4);
  assert.equal(events[2].pause, 800);
  assert.equal(predictions.length, 4);
});

test('Smart Turn 断句边缘有新语音时保留补充要求，孤立短音只多等一帧', async () => {
  const { context } = await workspace({}, true);
  const events = [], previews = [];
  const seg = new context.window.SpeechSegmenter({
    threshold: 0.015, silenceMs: 1200, predictTurn: async () => 0.98,
    onPreview: pcm => previews.push(pcm),
  }, (pcm, pause) => events.push({ pcm, pause }));
  const onset = new Int16Array(1600);
  onset.fill(900, 1280); // 20 ms above threshold, but 100 ms RMS is only 0.0123.
  const pushOnset = () => seg.push(onset, Math.sqrt(0.2) * 900 / 32768);
  frames(seg, 20, true);
  frames(seg, 7);
  await Promise.resolve();
  pushOnset();
  assert.equal(events.length, 0);
  frames(seg, 10, true);
  frames(seg, 7);
  await Promise.resolve();
  pushOnset();
  assert.equal(events.length, 0);
  frames(seg, 1);
  assert.equal(previews.length, 2);
  assert.deepEqual(events, [{ pcm: previews[1], pause: 900 }]);
});

test('全自动默认用 Smart Turn 独立判停，短回答不抢在问题前面，暂停可切回固定静音，G 模式不调用模型', async () => {
  const roles = [], requests = [];
  let prepared = 0;
  const { context, elements } = await workspace({
    async getServiceStatus() { return { asr: true }; },
    async prepareSmartTurn() { prepared++; },
    async predictTurn(pcm) { requests.push(pcm); return requests.length === 1 ? 0.1 : 0.99; },
    async primeTranscription() {},
    async transcribe(_, { speaker }) { roles.push(speaker); return { text: '', elapsedMs: 1 }; },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500}};showBusiness({local:true,interview:{interview_session_id:'test'}})");
  const toggle = elements.get('turn-detector');
  const modes = elements.get('interview-mode');
  const auto = elements.get('mode-auto'), manual = elements.get('mode-manual');
  assert.equal(elements.get('source-field').hidden, true);
  assert.equal(modes.hidden, false);
  assert.equal(auto.attributes['aria-pressed'], 'true');
  assert.equal(manual.attributes['aria-pressed'], 'false');
  assert.equal(elements.get('turn-mode').hidden, false);
  assert.equal(toggle.value, 'smart');
  await run('refreshWorkspaceServices()');
  await new Promise(resolve => setImmediate(resolve));
  const capture = elements.get('capture');
  await capture.onclick();
  assert.equal(toggle.disabled, true);
  assert.equal(modes.disabled, true);
  assert.equal(prepared, 1);
  const [system, mic] = run('captureInputs.map(x=>x.segmenter)');
  frames(system, 4, true);
  frames(system, 4);
  frames(mic, 4, true);
  frames(mic, 4);
  frames(system, 4);
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 9; i++) { frames(system, 1); frames(mic, 1); }
  assert.equal(roles.length, 0);
  assert.ok(system.frames.length && mic.frames.length);
  frames(system, 1);
  frames(mic, 1);
  await run("transcriptionQueues.get('dual')");
  assert.deepEqual(roles, ['interviewer', 'candidate']);
  await capture.onclick();
  assert.equal(toggle.disabled, false);
  toggle.value = 'silence';
  await toggle.onchange();
  await run('refreshWorkspaceServices()');
  assert.equal(toggle.value, 'silence');
  await capture.onclick();
  const fixed = run('captureInputs[0].segmenter');
  frames(fixed, 4, true);
  frames(fixed, 11);
  assert.ok(fixed.frames.length);
  frames(fixed, 1);
  assert.equal(fixed.frames.length, 0);
  await capture.onclick();
  toggle.value = 'smart';
  assert.equal(modes.disabled, false);
  await manual.onclick();
  assert.equal(auto.attributes['aria-pressed'], 'false');
  assert.equal(manual.attributes['aria-pressed'], 'true');
  assert.equal(elements.get('turn-mode').hidden, true);
  assert.equal(elements.get('long-audio').hidden, false);
  await capture.onclick();
  assert.equal(run('captureInputs.some(c=>c.options.predictTurn)'), false);
  await capture.onclick();
  await auto.onclick();
  assert.equal(auto.attributes['aria-pressed'], 'true');
  assert.equal(elements.get('turn-mode').hidden, false);
  assert.equal(elements.get('long-audio').hidden, true);
  assert.equal(requests.length, 2);
});

test('Smart Turn 首次加载不阻塞开场，加载结束后两路在原会话内启用', async () => {
  const loading = Promise.withResolvers();
  let prepared = 0;
  const { context, elements } = await workspace({
    async getServiceStatus() { return { asr: true }; },
    prepareSmartTurn() { prepared++; return loading.promise; },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{silenceMs:500}};showBusiness({local:true,interview:{interview_session_id:'test'}})");
  await run('refreshWorkspaceServices()');
  await run('refreshWorkspaceServices()');
  assert.equal(prepared, 1);
  assert.match(elements.get('segmentation-mode').textContent, /暂用固定静音/);
  await elements.get('capture').onclick();
  const inputs = run('captureInputs');
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every(input => !input.options.predictTurn));
  loading.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(inputs.every(input => input.options.predictTurn));
  assert.equal(elements.get('segmentation-mode').textContent, 'Smart Turn 智能断句');
  await elements.get('capture').onclick();
});

test('Smart Turn 启用失败或推理出错会告知用户并恢复两路静音断句', async () => {
  let fail = true;
  const { context, elements } = await workspace({
    async getServiceStatus() { return { asr: true }; },
    async prepareSmartTurn() { if (fail) throw new Error('下载失败'); },
    async predictTurn() { throw new Error('推理失败'); },
    async primeTranscription() {},
    async transcribe() { return { text: '', elapsedMs: 1 }; },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500}};workspaceServices={asr:true};showBusiness({local:true,interview:{interview_session_id:'test'}})");
  const toggle = elements.get('turn-detector');
  await run('refreshWorkspaceServices()');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toggle.value, 'silence');
  assert.match(elements.get('toast').textContent, /下载失败/);
  fail = false;
  toggle.value = 'smart';
  await toggle.onchange();
  await elements.get('capture').onclick();
  const seg = run('captureInputs[0].segmenter');
  frames(seg, 3, true);
  frames(seg, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(toggle.value, 'silence');
  assert.match(elements.get('toast').textContent, /推理失败/);
  assert.equal(run('captureInputs.some(c=>c.options.predictTurn)'), false);
  frames(seg, 8);
  assert.equal(seg.frames.length, 0);
});

test('全自动双路不需 G，合并短停顿，保留非提问发言，只有面试官问题触发回答', async () => {
  const heard = [], asked = [];
  const previews = [], finals = [];
  const responses = [
    { text: '我先介绍面试流程。', isQuestion: false },
    { text: '你刚说到库存，怎么避免超卖？', isQuestion: true },
    { text: '我使用乐观锁，你听得见吗？', inDialogue: true },
    { text: '它的缺点呢？', isQuestion: true },
  ];
  const { context, elements } = await workspace({
    async startInterview() { return { local: true, interview: { interview_session_id: 'auto' } }; },
    async resetConversation(enabled) { return enabled ? 'conversation' : undefined; },
    async primeTranscription(pcm) { previews.push(pcm); },
    async transcribe(pcm, { speaker, conversationId }) {
      finals.push(pcm);
      heard.push([speaker, conversationId]);
      return { ...responses[heard.length - 1], elapsedMs: 123 };
    },
    async ask(text) { asked.push(text); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500,answerSkill:'test'}}; answerSkills=[{id:'test',name:'测试'}];" +
    "workspaceServices={asr:true}; showBusiness({local:true}); cloudEnabled=true; $('auto-ask').checked=true");
  assert.equal(elements.get('mode-auto').attributes['aria-pressed'], 'true');
  elements.get('turn-detector').value = 'silence';
  await elements.get('auto-ask').onchange();
  await elements.get('capture').onclick();
  const [system, mic] = run('captureInputs');
  assert.ok(system.recording && mic.recording);
  assert.equal(await pressG(context), false);
  const speak = (input, pause = 12) => {
    for (let i = 0; i < 6 + pause; i++) input.segmenter.push(new Int16Array(1600), i < 6 ? 0.1 : 0);
  };
  speak(system);
  speak(system, 10);
  assert.equal(system.segmenter.frames.length, 16);
  speak(system, 8);
  speak(system);
  speak(mic);
  speak(system);
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(heard, ['interviewer','interviewer','candidate','interviewer'].map(s => [s, 'conversation']));
  assert.equal(previews.length, 5);
  assert.equal(finals[0], previews[0]);
  assert.equal(finals[1], previews[3]);
  assert.equal(finals[3], previews[4]);
  assert.deepEqual(asked, [responses[1].text, responses[3].text]);
  const [latest, candidate, first, intro] = elements.get('segments').children;
  assert.equal(latest.children.at(-1).children[1].attributes['aria-current'], 'true');
  assert.equal(first.children.at(-1).children[1].attributes['aria-current'], 'false');
  assert.equal(candidate.children.at(-1).children[1].hidden, true);
  assert.match(intro.children.at(-1).children[0].textContent, /未自动提问/);
  assert.equal(intro.children.at(-1).children[1].hidden, false);
  await elements.get('capture').onclick();
  assert.ok(mic.stopping && system.stopping);
});

test('全自动双路保留重复转写，只回答一次；候选人作答后允许再问', async () => {
  const asked = [];
  const rows = ['缓存如何更新？', '缓存如何更新。', '使用删除策略。', '缓存如何更新？'];
  const { context, elements } = await workspace({
    async transcribe() { return { text: rows.shift(), isQuestion: true, elapsedMs: 4 }; },
    async ask(question) { asked.push(question); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{answerSkill:'test'}};answerSkills=[{id:'test',name:'测试'}];" +
    "workspaceServices={asr:true}; showBusiness({local:true,interview:{interview_session_id:'auto'}});" +
    "captureSource='dual-auto';cloudEnabled=true;$('auto-ask').checked=true");
  for (const role of ['interviewer', 'interviewer', 'candidate', 'interviewer']) {
    run("newSegment(new Int16Array(1600).buffer,'system','" + role + "',1200)");
  }
  await Promise.all(run('transcriptionQueues.values()'));
  assert.equal(elements.get('segments').children.length, 4);
  assert.deepEqual(asked, ['缓存如何更新？', '缓存如何更新？']);
  const duplicate = elements.get('segments').children[2].children.at(-1);
  assert.match(duplicate.children[0].textContent, /手动再问/);
  assert.equal(duplicate.children[1].hidden, false);
});

test('工作台一键连接本机 Codex，显示实际模型，自动回答保持关闭，读取失败可重试', async () => {
  const attempts = [];
  const { context, elements } = await workspace({
    async configureCloud(input) {
      attempts.push({ ...input });
      if (attempts.length === 1) throw new Error('请先登录 Codex');
      return { enabled: true, provider: 'codex', service: '本机 Codex', model: 'second', effort: 'max',
        codexModels: [{ model: 'first', isDefault: true, efforts: ['low'] }, { model: 'second', efforts: ['low', 'max'] }] };
    },
    async stopAnswer() {},
  }, true);
  vm.runInContext('renderCloud({enabled:false})', context);
  const connect = elements.get('codex-connect');
  assert.equal(connect.hidden, false);
  const first = connect.onclick();
  assert.equal(connect.disabled, true);
  assert.equal(elements.get('codex-use-local').disabled, true);
  await first;
  assert.match(elements.get('toast').textContent, /请先登录/);
  assert.equal(connect.disabled, false);
  assert.equal(elements.get('auto-ask').disabled, true);
  await connect.onclick();
  assert.deepEqual(attempts[1], { provider: 'codex', useLocalConfig: true });
  assert.equal(connect.hidden, true);
  assert.equal(elements.get('codex-model').value, 'second');
  assert.equal(elements.get('codex-model').options.length, 2);
  assert.equal(elements.get('codex-effort').value, 'max');
  elements.get('codex-model').value = 'first';
  elements.get('codex-model').onchange();
  assert.equal(elements.get('codex-effort').value, 'low');
  assert.match(elements.get('cloud-action').textContent, /本机 Codex · second · 手动提问/);
  assert.match(elements.get('cloud-status').textContent, /second · max/);
  assert.equal(elements.get('auto-ask').disabled, false);
  assert.equal(elements.get('auto-ask').checked, false);
  vm.runInContext("renderCloud({enabled:true,service:'百炼',model:'deepseek'})", context);
  assert.equal(connect.hidden, true);
  assert.equal(elements.get('codex-use-local').hidden, true);
});

test('面试低延迟仅切换当前 Codex 模型的推理强度，已在 low 和不支持时隐藏入口', async () => {
  const attempts = [];
  const status = { enabled: true, provider: 'codex', service: '本机 Codex', model: 'preferred', effort: 'max' };
  const { context, elements } = await workspace({
    async configureCloud(input) { attempts.push({ ...input }); return { ...status, effort: input.effort }; },
    async stopAnswer() {},
  }, true);
  const render = data => vm.runInContext('renderCloud(' + JSON.stringify(data) + ')', context);
  render(status);
  const fast = elements.get('codex-fast');
  assert.equal(fast.hidden, false);
  await fast.onclick();
  assert.deepEqual(attempts, [{ provider: 'codex', model: 'preferred', effort: 'low' }]);
  assert.equal(fast.hidden, true);
  assert.equal(elements.get('auto-ask').checked, false);
  render({ ...status, codexModels: [{ model: 'preferred', efforts: ['max'] }] });
  assert.equal(fast.hidden, true);
});

async function codexInterview(t) {
  const { LocalSession, interviewerSegment } = require('../src/local-session.cjs');
  const session = new LocalSession();
  const calls = [];
  let next, onAnswer;
  const { context, elements } = await workspace({
    onAnswer(callback) { onAnswer = callback; },
    async transcribe(_pcm, { id, speaker, prefix, conversationId }) {
      const recent = session.dialogue.slice(-2);
      const inDialogue = session.recordSpeech(id, speaker, next, conversationId);
      return { text: next, inDialogue, elapsedMs: 1,
        ...(speaker === 'interviewer' && interviewerSegment(next, prefix, inDialogue ? recent : undefined)) };
    },
    async ask(question, { id }) { calls.push({ question, id, time: Date.now() }); return { started: true }; },
    async stopAnswer() {},
    async warmCloud() {},
    async resetConversation(enabled) { return session.resetConversation(enabled); },
  }, true);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  Object.assign(context, { setTimeout, clearTimeout, performance: { now: () => Date.now() } });
  const run = code => vm.runInContext(code, context);
  run("config={practice:{answerSkill:'test'}};answerSkills=[{id:'test',name:'测试'}];" +
    "showBusiness({local:true,interview:{interview_session_id:'auto'}});captureSource='dual-auto';" +
    "renderCloud({enabled:true,provider:'codex',service:'本机 Codex',model:'test'});");
  const auto = elements.get('auto-ask');
  auto.checked = true;
  await auto.onchange();
  async function speak(text, role = 'interviewer') {
    next = text;
    run(role === 'interviewer' ? "newSegment(new ArrayBuffer(3200),'system','interviewer',1200)"
      : "newSegment(new ArrayBuffer(3200),'microphone','candidate',1200)");
    await run("transcriptionQueues.get('dual')");
    return elements.get('segments').children[0].children.at(-1).children;
  }
  const finish = (event = { type: 'done' }) => onAnswer({ id: calls.at(-1).id, ...event });
  return { speak, calls, finish, auto, elements };
}

test('省略主语的追问要有本人作答，设备确认和面试官自述不算，清空对话后不再引用', async t => {
  const { speak, calls, finish, elements } = await codexInterview(t);
  await speak('我先介绍一下团队。');
  await speak('然后呢？');
  await speak('好的，能听到。', 'candidate');
  await speak('继续。');
  assert.equal(calls.length, 0);
  await speak('我们先查了慢查询日志。', 'candidate');
  await speak('嗯，好的。');
  await speak('继续。');
  assert.deepEqual(calls.map(c => c.question), ['继续。']);
  finish();
  t.mock.timers.tick(3100);
  await speak('我做了索引优化。', 'candidate');
  await elements.get('conversation-clear').onclick();
  await speak('然后呢？');
  assert.equal(calls.length, 1);
  await speak('您想听缓存还是数据库？', 'candidate');
  await speak('数据库。');
  assert.equal(calls[1].question, '数据库。');
  finish();
  t.mock.timers.tick(3100);
  await speak('您想听缓存还是数据库？', 'candidate');
  await speak('先休息一下。');
  await speak('数据库。');
  assert.equal(calls.length, 2);
  await speak('我先把接口拆开。', 'candidate');
  const conversation = elements.get('conversation-enabled');
  conversation.checked = false;
  await conversation.onchange();
  await speak('我做了慢查询分析。', 'candidate');
  await speak('继续。');
  await speak('如何验证结果？');
  assert.deepEqual(calls.map(c => c.question), ['继续。', '数据库。', '如何验证结果？']);
});

test('自动回答从首个正文片段计时，格式符不抢首字，短答即时展示', async t => {
  const { speak, finish, elements } = await codexInterview(t);
  await speak('用什么方式防止重复扣款？');
  const [, , body, status] = elements.get('answers').children.at(-1).children;
  finish({ type: 'delta', delta: '**' });
  assert.equal(body.children.length, 0);
  t.mock.timers.tick(500);
  finish({ type: 'delta', delta: '幂等键**', firstMs: 500 });
  assert.equal(body.children[0].children[1].textContent, '幂等键');
  assert.match(status.textContent, /问完→首字约 1700 ms/);
  t.mock.timers.tick(300);
  finish({ type: 'done', firstMs: 500, totalMs: 800 });
  assert.match(status.textContent, /问完→首字约 1700 ms.*短答完成约 2000 ms/);
});

test('原 60 条逐条重放，使用本地判断和实际工作台提交路径，等待或忽略的片段不会延迟补发', async t => {
  const samples = require('./fixtures/interview-intent.json');
  const { interviewIntent } = require('../src/local-session.cjs');
  const { speak, calls, finish } = await codexInterview(t);
  for (const [expected, text] of samples) {
    assert.equal(interviewIntent(text), expected, text);
    const before = calls.length;
    await speak(text);
    if (expected === 'answer') finish();
    t.mock.timers.tick(10000); // Isolate utterances just like the baseline.
    assert.equal(calls.length - before, Number(expected === 'answer'), text);
  }
  assert.equal(samples.length, 60);
  assert.equal(calls.length, 27);
});

test('Codex 首题立即发，半句拼接、同题补充合并、跨题去重，上一题结束且距发起满 3 秒才发下一题', async t => {
  const { speak, calls, finish, elements } = await codexInterview(t);
  await speak('假如主库宕机，');
  assert.equal(calls.length, 0);
  await speak('怎么继续提供服务？');
  assert.equal(calls[0].question, '假如主库宕机，\n怎么继续提供服务？');
  await speak('能介绍一下你的实习吗？');
  await speak('再具体一点。');
  await speak('数据库索引为什么能加快查询？');
  await speak('请问，能介绍一下你的实习吗？');
  assert.equal(calls.length, 1);
  assert.match(elements.get('queue-status').textContent, /等待回答 2 条/);
  t.mock.timers.tick(500);
  finish();
  t.mock.timers.tick(2499);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.equal(calls[1].question, '能介绍一下你的实习吗？\n再具体一点。');
  assert.equal(calls[1].time - calls[0].time, 3000);
  t.mock.timers.tick(6500);
  assert.equal(calls.length, 2, '收到开始回执不代表流式生成已结束');
  finish();
  assert.equal(calls[2].question, '数据库索引为什么能加快查询？');
  await speak('你是说索引的结构吗？', 'candidate');
  await speak('数据库索引为什么能加快查询？');
  finish();
  t.mock.timers.tick(3000);
  assert.equal(calls.length, 4, '候选人插话后允许追问');
});

test('同一句的提问词可以在前半段，换人、换题或清空前文后不再拼接', async t => {
  const { speak, calls, finish, elements } = await codexInterview(t);
  await speak('能不能把刚才的，');
  await speak('架构图画出来。');
  assert.equal(calls[0].question, '能不能把刚才的，\n架构图画出来。');
  finish();
  t.mock.timers.tick(3100);
  await speak('假设只有一台机器，');
  await speak('下一个问题，如何保证消息顺序？');
  assert.equal(calls[1].question, '下一个问题，如何保证消息顺序？');
  finish();
  await speak('能不能把之前的，');
  await speak('可以。', 'candidate');
  await speak('流程画出来。');
  await speak('能不能把之前的，');
  await elements.get('conversation-clear').onclick();
  await speak('流程画出来。');
  t.mock.timers.tick(15000);
  assert.equal(calls.length, 2);
});

test('Codex 等候期间可取消单题、关闭自动回答、清空上下文或停止，均不补发', async t => {
  const { speak, calls, finish, auto, elements } = await codexInterview(t);
  await speak('介绍一下你的项目。');
  finish();
  const [, cancel] = await speak('说说压测结果。');
  assert.equal(cancel.textContent, '取消排队');
  cancel.onclick();
  assert.equal(cancel.textContent, '用这句提问');
  await speak('如何重试？');
  auto.checked = false;
  auto.onchange();
  auto.checked = true;
  await auto.onchange();
  await speak('缓存放在哪？');
  await elements.get('conversation-clear').onclick();
  await speak('怎么回滚？');
  elements.get('stop-answer').onclick();
  t.mock.timers.tick(15000);
  assert.equal(calls.length, 1);
  assert.equal(elements.get('stop-answer').disabled, true);
  assert.equal(elements.get('queue-status').textContent, '没有等待中的任务');
});

test('Codex 在自动问题等待时先处理手动提问，手动结束后仍按间隔提交待发问题', async t => {
  const { speak, calls, finish } = await codexInterview(t);
  await speak('请介绍一下项目。');
  await speak('缓存如何更新？');
  const [, manual] = await speak('说得深一点。');
  manual.onclick();
  assert.equal(calls.length, 1);
  finish();
  assert.equal(calls[1].question, '说得深一点。');
  finish();
  t.mock.timers.tick(2999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.equal(calls[2].question, '缓存如何更新？');
});

test('Codex 明确限流后取消积压问题，继续双路转写，不自动重试；恢复后只发新题', async t => {
  const { speak, calls, finish, auto, elements } = await codexInterview(t);
  await speak('谈谈你的项目。');
  await speak('怎么部署？');
  finish({ type: 'error', code: 'CODEX_LIMIT', message: '额度不足' });
  assert.equal(auto.checked, false);
  await speak('把刚才的架构图解释一下。');
  await speak('可以。', 'candidate');
  t.mock.timers.tick(30000);
  assert.equal(elements.get('segments').children.length, 4);
  assert.equal(calls.length, 1);
  auto.checked = true;
  await auto.onchange();
  await speak('为什么选这个？');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].question, '为什么选这个？');
  finish({ type: 'error', message: '网络故障' });
  assert.equal(auto.checked, true);
});

test('双路明确关闭连续对话后，切换自动回答或 G 手动模式不会重新开启麦克风上下文', async () => {
  const changes = [];
  const { context, elements } = await workspace({
    async resetConversation(enabled) {
      changes.push(enabled);
      return enabled ? 'active' : undefined;
    },
  }, true);
  vm.runInContext("config={practice:{}}; cloudEnabled=true; renderConversation()", context);
  const automatic = elements.get('auto-ask'), conversation = elements.get('conversation-enabled');
  automatic.checked = true;
  await automatic.onchange();
  assert.equal(conversation.checked, true);
  conversation.checked = false;
  await conversation.onchange();
  automatic.checked = false;
  await automatic.onchange();
  automatic.checked = true;
  await automatic.onchange();
  await elements.get('mode-manual').onclick();
  assert.deepEqual(changes, [true, false]);
  assert.equal(vm.runInContext('questionOptions().conversationId', context), undefined);
});

test('本机双路 G 只切换面试官，候选人持续转写且无提问入口，排队的发言先于追问处理', async () => {
  const heard = [], asked = [];
  const ready = Promise.withResolvers();
  const { context, elements } = await workspace({
    async startInterview() { return { local: true, interview: { interview_session_id: 'dual' } }; },
    async resetConversation(enabled) { return enabled ? 'dual-chat' : undefined; },
    async transcribe(_pcm, { speaker, conversationId }) {
      heard.push([speaker, conversationId]);
      if (heard.length === 1) await ready.promise;
      return { text: speaker === 'candidate' ? '我选甲，可以吗？' : '为什么选它？', inDialogue: true };
    },
    async ask(text) { asked.push(text); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config={practice:{threshold:0.015,silenceMs:500,answerSkill:'test'}}; answerSkills=[{id:'test',name:'测试'}];" +
    "workspaceServices={asr:true}; showBusiness({local:true}); cloudEnabled=true; $('auto-ask').checked=true");
  await elements.get('mode-manual').onclick();
  await elements.get('capture').onclick();
  const [system, mic] = run('captureInputs');
  assert.equal(system.recording, false);
  assert.equal(mic.recording, true);
  const speak = input => {
    for (let i = 0; i < 10; i++) input.segmenter.push(new Int16Array(1600), i < 4 ? 0.1 : 0);
  };
  speak(mic);
  await pressG(context);
  assert.equal(system.recording, true);
  assert.equal(system.segmenter.longAudioMode, true);
  assert.equal(mic.segmenter.longAudioMode, false);
  speak(mic);
  speak(system);
  assert.equal(system.segmenter.frames.length, 10);
  await pressG(context);
  assert.equal(system.recording, false);
  assert.equal(mic.recording, true);
  assert.equal(run('captureInputs[1]'), mic);
  assert.equal(asked.length, 0);
  ready.resolve();
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(heard, [['candidate','dual-chat'],['candidate','dual-chat'],['interviewer','dual-chat']]);
  assert.deepEqual(asked, ['为什么选它？']);
  const [question, candidate] = elements.get('segments').children;
  assert.match(question.children[0].textContent, /面试官/);
  assert.match(candidate.children[0].textContent, /候选人/);
  assert.equal(candidate.children.at(-1).children[1].hidden, true);
  assert.equal(candidate.children.at(-1).children[1].onclick, undefined);
  await pressG(context);
  speak(system);
  system.onEnd('long-audio-limit');
  assert.equal(system.recording, false);
  assert.equal(mic.recording, true);
  assert.equal(run('captureBusy'), true);
  await elements.get('capture').onclick();
  assert.ok(mic.stopping && system.stopping);
});

test('G 仅在本机工作台可录音时生效，输入、组合键及长按不触发', async () => {
  const { context, elements } = await workspace({}, true);
  assert.equal(await pressG(context), false, '服务尚未就绪');
  vm.runInContext('workspaceServices={asr:true}; showBusiness({local:true})', context);
  for (const overrides of [
    { code: 'KeyH', key: 'h' }, { repeat: true }, { isComposing: true }, { defaultPrevented: true },
    { altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
    { target: { isContentEditable: true } }, { target: { matches: () => true } },
  ]) assert.equal(await pressG(context, overrides), false);
  elements.get('workspace').hidden = true;
  assert.equal(await pressG(context), false);
  assert.equal((await workspace()).context.window.onkeydown, undefined);
});

test('额度圆环按完整流水中的累计扣时显示剩余比例', async () => {
  const offsets = [];
  const { context, elements } = await workspace({
    async listLedger(offset) {
      offsets.push(offset);
      return { entries: offset === 0
        ? [{ entry_kind: 'usage', gift_delta_seconds: -5, paid_delta_seconds: -5 }, ...Array(49).fill({ entry_kind: 'gift' })]
        : [{ entry_kind: 'usage', gift_delta_seconds: -20, paid_delta_seconds: 0 }] };
    },
  });
  vm.runInContext("showBusiness({ username: 'student', balance: { gift_seconds: 40, paid_seconds: 30 } });", context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(offsets, [0, 50]);
  assert.equal(elements.get('sidebar-quota').style['--remaining-share'], '70%');
  assert.equal(elements.get('quota-popover-used').textContent, '30 秒');
  assert.equal(elements.get('quota-popover-total').textContent, '1 分 10 秒');
});

test('管理员赠送后同一登录自动刷新额度、流水和开场按钮', async () => {
  const username = 'student';
  let grant = 0, balanceReads = 0, onBusiness;
  const { context, elements, scheduledIntervals } = await workspace({
    onBusinessState(callback) { onBusiness = callback; },
    async refreshBalance() {
      balanceReads++;
      onBusiness({ username, balance: { gift_seconds: grant, paid_seconds: 0 } });
    },
    async listLedger() {
      return { entries: grant ? [{ entry_kind: 'gift', gift_delta_seconds: grant, paid_delta_seconds: 0, created_at: 0 }] : [] };
    },
  });
  scheduledIntervals[0]();
  assert.equal(balanceReads, 0);
  vm.runInContext('workspaceServices = { asr: true, answer: true }', context);
  onBusiness({ username, balance: { gift_seconds: 0, paid_seconds: 0 } });
  assert.equal(elements.get('capture').disabled, true);
  elements.get('entitlements').hidden = false;

  grant = 120;
  scheduledIntervals[0]();
  await vm.runInContext('quotaRefresh', context);
  assert.equal(elements.get('quota-popover-total').textContent, '2 分 0 秒');
  assert.equal(elements.get('ledger-entries').children[0].children[1].textContent, '管理员赠送');
  assert.equal(elements.get('capture').disabled, false);

  grant = 180;
  await elements.get('sidebar-quota-popover').ontoggle({ newState: 'open' });
  assert.equal(elements.get('quota-popover-total').textContent, '3 分 0 秒');
  assert.equal(balanceReads, 2);
});

test('掉线时仍能复盘本机记录，重新验证后恢复在线功能', async () => {
  const signedIn = { username: 'student', balance: { gift_seconds: 60, paid_seconds: 0 } };
  const record = { id: 'scene', startedAt: 0, chargedSeconds: 10, questions: [{ id: 'one', text: '请介绍项目', answer: '回答内容', hasAudio: true }] };
  let entries = [record], onBusiness, available = false, healthChecks = 0, played = false;
  const { context, elements } = await workspace({
    onBusinessState(callback) { onBusiness = callback; },
    async refreshBalance() {
      onBusiness({ ...signedIn, balanceRefreshFailed: !available });
      if (!available) throw new Error('网络暂不可用');
    },
    async getServiceStatus() { healthChecks++; return { asr: true, answer: true }; },
    async startInterview() { assert.fail('断线期间不应开场'); },
    async listInterviewRecords() { return { entries: entries.map(({ questions, ...entry }) => ({ ...entry, questionCount: questions.length })), storageBytes: 120 }; },
    async getInterviewRecord(id) { assert.equal(id, 'scene'); return record; },
    async getInterviewAudio(id, questionId) { assert.deepEqual([id, questionId], ['scene', 'one']); return new Uint8Array(120); },
    async exportInterviewRecord(id) { assert.equal(id, 'scene'); return '面试记录.zip'; },
    async removeInterviewRecord(id) { assert.equal(id, 'scene'); entries = []; return true; },
  });
  context.document.getElementById('history-audio').play = async () => { played = true; };
  vm.runInContext('workspaceServices = { asr: true, answer: true }', context);
  onBusiness(signedIn);
  await context.window.onoffline();
  assert.equal(elements.get('capture').disabled, true);
  assert.match(elements.get('interview-notice').textContent, /正在重连/);
  assert.equal(elements.get('kb-server-fields').disabled, true);
  await elements.get('capture').onclick();

  assert.equal(vm.runInContext("showView('interview-history')", context), true);
  await vm.runInContext('openInterviewHistory()', context);
  assert.equal(elements.get('history-question').textContent, '请介绍项目');
  await elements.get('history-play').onclick();
  assert.equal(played, true);
  await elements.get('history-export').onclick();
  assert.match(elements.get('toast').textContent, /已导出/);
  await elements.get('history-remove').onclick();
  assert.equal(elements.get('history-list').children.length, 0);

  available = true;
  await context.window.ononline();
  assert.equal(healthChecks, 1);
  assert.equal(elements.get('capture').disabled, false);
  assert.equal(elements.get('kb-server-fields').disabled, false);
});

test('本场看板面试中隐藏历史，暂停不清空，结束后按场导出问答，下一场从空白开始', async () => {
  const entry = { id: 'a', startedAt: 0, endedAt: 1, questions: [
    { id: 'q', text: '怎么评测？', presentation: { speaker: 'interviewer' } },
  ] };
  const exported = [];
  const { context, elements } = await workspace({
    async listInterviewRecords() { return { entries: [entry], storageBytes: 0 }; },
    async getInterviewRecord() { return entry; },
    async exportDialogue(id) { exported.push(id); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("showBusiness({local:true,interview:{interview_session_id:'a'}})");
  assert.equal(elements.get('history-nav').hidden, true);
  assert.equal(run("showView('interview-history')"), false);
  run("transcriptCard('system',32000,'interviewer');transcriptCard('microphone',32000,'candidate');answerCards.set('q',{});showBusiness(business)");
  assert.equal(run('segmentCount'), 2);
  assert.equal(elements.get('segments').children[0].dataset.speaker, 'candidate');
  run('showBusiness({local:true})');
  assert.equal(elements.get('history-nav').hidden, false);
  await run('openInterviewHistory()');
  assert.equal(elements.get('history-dialogue').hidden, false);
  await elements.get('history-dialogue').onclick();
  assert.deepEqual(exported, ['a']);
  run("showBusiness({local:true,interview:{interview_session_id:'b'}})");
  assert.equal(run('segmentCount + answerCards.size'), 0);
  assert.equal(elements.get('segments').firstElementChild, elements.get('transcript-empty'));
  assert.equal(elements.get('answers').firstElementChild, elements.get('answer-empty'));
});

test('个人版按场展示原话，折叠 AI 提示，复盘引用可以回到对应片段', async () => {
  const entry = { id: 'demo', startedAt: 0, endedAt: 1, elapsedSeconds: 60, questionCount: 3,
    preview: '如何验证？具体怎么做？', hasReview: true };
  const record = { ...entry, review: '核对 **[片段2]** 和 [片段99]', questions: [
    { id: 'a', transcript: '如何验证？', text: '整理后的提问', answer: '参考建议', presentation: { speaker: 'interviewer' } },
    { id: 'b', transcript: '我实际说的内容', text: '修改过的内容', hasAudio: true, presentation: { speaker: 'candidate' } },
    { id: 'c', text: '第三个片段' },
  ] };
  let saved;
  const { context, elements } = await workspace({
    async listInterviewRecords() { return { entries: [entry], storageBytes: 120 }; },
    async getInterviewRecord(id) { assert.equal(id, entry.id); return record; },
    async saveInterviewAudio(id, question) { saved = [id, question]; },
  }, true);
  await vm.runInContext('openInterviewHistory()', context);
  assert.equal(elements.get('history-list').firstElementChild.attributes['aria-current'], 'true');
  assert.equal(elements.get('history-title').textContent, '如何验证？');
  assert.match(elements.get('history-meta').textContent, /1 分钟 · 3 段/);
  const [asked, spoken, unknown] = elements.get('history-turns').children;
  assert.equal(asked.children[1].textContent, '如何验证？');
  assert.equal(spoken.children[1].textContent, '我实际说的内容');
  assert.equal(unknown.dataset.speaker, 'unknown');
  assert.equal(elements.get('history-hint').hidden, false);
  const fold = asked.children[2];
  assert.equal(fold.tagName, 'details');
  assert.equal(fold.children[1].textContent, '提问内容 · 整理后的提问');
  fold.open = true;
  fold.ontoggle();
  assert.equal(fold.children[2].firstElementChild.firstElementChild, '参考建议');
  await spoken.firstElementChild.children.at(-1).children[1].onclick();
  assert.deepEqual(saved, ['demo', 'b']);
  elements.get('history-review-tab').onclick();
  assert.equal(elements.get('history-timeline').hidden, true);
  const paragraph = elements.get('history-report-text').firstElementChild;
  const ref = paragraph.children[1].children[1];
  assert.equal(ref.textContent, '[片段2]');
  assert.match(paragraph.children.at(-1), /\[片段99\]/);
  let focused = false;
  spoken.scrollIntoView = () => { focused = true; };
  ref.onclick();
  assert.equal(focused, true);
  assert.equal(elements.get('history-report').hidden, true);
  assert.equal(elements.get('history-talk-tab').attributes['aria-selected'], 'true');
});

test('个人版切换场次会丢弃迟到的录音和详情，旧场次及空列表不显示上场问答', async () => {
  let entries = ['recent', 'pending', 'old'].map(id => ({ id, startedAt: 0, endedAt: 1, questionCount: 1 }));
  let resolveAudio, resolveRead;
  const { context, elements } = await workspace({
    async listInterviewRecords() { return { entries, storageBytes: 12 }; },
    async getInterviewRecord(id) {
      if (id === 'pending') return new Promise(resolve => { resolveRead = resolve; });
      return { id, endedAt: 1, questions: [{ id: 'q', hasAudio: true, text: id,
        presentation: id === 'old' ? undefined : { speaker: 'interviewer' } }] };
    },
    async getInterviewAudio() { return new Promise(resolve => { resolveAudio = resolve; }); },
    async removeInterviewRecord(id) { assert.equal(id, 'old'); entries = []; return true; },
  }, true);
  await vm.runInContext('openInterviewHistory()', context);
  const [, pending, old] = elements.get('history-list').children;
  const audio = elements.get('history-turns').firstElementChild.firstElementChild.children.at(-1).firstElementChild.onclick();
  const read = pending.onclick();
  await old.onclick();
  resolveRead({ id: 'pending', questions: [] });
  resolveAudio(new Uint8Array(120));
  await Promise.all([audio, read]);
  assert.equal(elements.get('history-audio').hidden, true);
  assert.equal(elements.get('history-turns').firstElementChild.children[1].textContent, 'old');
  assert.equal(elements.get('history-dialogue').hidden, true);
  assert.equal(elements.get('history-review').hidden, true);
  assert.match(elements.get('history-hint').textContent, /完整备份/);
  await elements.get('history-remove').onclick();
  assert.equal(elements.get('history-turns').children.length, 0);
  assert.equal(elements.get('history-empty').hidden, false);
  assert.equal(elements.get('history-detail').hidden, true);
});

test('面试记录按场次折叠，选题切换详情，忽略已收起场次迟到的读取结果', async () => {
  const recent = { id: 'recent', startedAt: 1000, questions: [
    { id: 'one', text: '介绍项目', answer: '项目概况' },
    { id: 'two', text: '如何衡量效果', answer: '对比前后数据' },
  ] };
  const older = { id: 'older', startedAt: 0, questions: [{ id: 'one', text: '讲一次团队合作' }] };
  let resolveOlder;
  const olderResult = new Promise(resolve => { resolveOlder = resolve; });
  const reads = [];
  const { context, elements } = await workspace({
    async listInterviewRecords() {
      return { entries: [recent, older].map(({ questions, ...entry }) => ({ ...entry, questionCount: questions.length })), storageBytes: 120 };
    },
    async getInterviewRecord(id) {
      reads.push(id);
      return id === recent.id ? recent : olderResult;
    },
  });
  await vm.runInContext("showBusiness({ username: 'student' }); openInterviewHistory()", context);
  const [recentScene, olderScene] = elements.get('history-list').children;
  const [recentToggle, recentQuestions] = recentScene.children;
  const [olderToggle, olderQuestions] = olderScene.children;
  assert.deepEqual(reads, ['recent']);
  assert.equal(recentToggle.attributes['aria-expanded'], 'true');
  assert.equal(recentToggle.attributes['aria-controls'], recentQuestions.id);
  assert.equal(olderQuestions.hidden, true);
  assert.deepEqual(recentQuestions.children.map(button => button.textContent), ['介绍项目', '如何衡量效果']);
  recentQuestions.children[1].onclick();
  assert.equal(recentQuestions.children[1].attributes['aria-current'], 'true');
  assert.equal(elements.get('history-session-id').textContent, 'recent');
  assert.equal(elements.get('history-question').textContent, '如何衡量效果');
  assert.equal(elements.get('history-answer').children[0].children[0], '对比前后数据');

  const opening = olderToggle.onclick();
  assert.equal(recentQuestions.hidden, true);
  assert.equal(olderToggle.attributes['aria-expanded'], 'true');
  await olderToggle.onclick();
  resolveOlder(older);
  await opening;
  assert.equal(olderQuestions.hidden, true);
  assert.equal(olderQuestions.children.length, 0);
  assert.equal(elements.get('history-detail').hidden, true);
  await olderToggle.onclick();
  assert.deepEqual(olderQuestions.children.map(button => button.textContent), ['讲一次团队合作']);
  assert.equal(elements.get('history-session-id').textContent, 'older');
  assert.equal(elements.get('history-detail').hidden, false);
});

test('一键开场先检查两路音源，拒绝开场时关闭已打开的设备', async () => {
  const setup = async fail => {
    const opened = [], closed = [];
    let starts = 0;
    const { context, elements } = await workspace({
      async startInterview() {
        assert.deepEqual(opened, [['system', false], ['microphone', false]]);
        assert.equal(elements.get('capture').disabled, true);
        starts++;
        return { username: 'student', interview: { interview_session_id: 'session', elapsed_seconds: 0 } };
      },
    });
    context.window.AudioCapture = class extends context.window.AudioCapture {
      async start(source) {
        this.source = source;
        opened.push([source, this.recording]);
        if (fail && source === 'microphone') throw new Error('设备不可用');
      }
      async stop() { closed.push(this.source); }
    };
    vm.runInContext("config = { practice: {}, asr: {} }; workspaceServices = { asr: true, answer: true }; showBusiness({ username: 'student', balance: { gift_seconds: 60, paid_seconds: 0 } });", context);
    assert.equal(elements.get('capture-label').textContent, '开始面试');
    await elements.get('capture').onclick();
    assert.equal(starts, fail ? 0 : 1);
    if (fail) {
      assert.deepEqual(closed.sort(), ['microphone', 'system']);
      assert.equal(elements.get('capture-label').textContent, '开始面试');
    } else {
      assert.equal(vm.runInContext('captureInputs.every(input => input.recording)', context), true);
      assert.equal(elements.get('capture-label').textContent, '暂停采音');
      assert.equal(elements.get('workbench-main').hidden, false);
      assert.equal(elements.get('workspace-overview').hidden, true);
      assert.equal(elements.get('campus-status').textContent, '本场已用 0 秒');
      vm.runInContext('showBusiness({ ...business, interview: { ...business.interview, elapsed_seconds: 65 } })', context);
      assert.equal(elements.get('campus-status').textContent, '本场已用 1 分 5 秒');
    }
  };
  await setup(true);
  await setup(false);
});

test('在同一份识别列表定位回答，流式更新保留阅读位置', async () => {
  let answer;
  const { context, elements } = await workspace({ onAnswer(callback) { answer = callback; } });
  const questions = vm.runInContext(`
    config = { practice: { answerSkill: 'test' } }; answerSkills = [{id:'test', name:'测试'}];
    ['one', 'two'].map(id => {
      const record = transcriptCard('microphone', 32000);
      openAutomaticAnswer(id, record.ask);
      showTranscription(record, { text: id, elapsedMs: 20 }, id);
      return record.ask;
    });
  `, context);
  const area = elements.get('answers');
  assert.equal(elements.get('segments').children.length, 2);
  assert.equal(questions[0].textContent, '查看回答');
  assert.equal(questions[1].attributes['aria-controls'], area.children[1].id);
  assert.equal(questions[0].attributes['aria-current'], 'true');
  area.scrollTop = 10;
  answer({ id: 'one', type: 'delta', delta: '**重点**\n- 第一条\n- 第二条' });
  assert.equal(area.scrollTop, 10);
  assert.equal(area.children[0].children[2].children[0].children[1].tagName, 'strong');
  assert.equal(area.children[0].children[2].children[1].tagName, 'ul');
  assert.equal(area.children[0].children[2].children[1].children.length, 2);
  area.getBoundingClientRect = () => ({ top: 25 });
  area.children[0].getBoundingClientRect = () => ({ top: 20 });
  area.children[1].getBoundingClientRect = () => ({ top: 115 - area.scrollTop });
  area.scrollHeight = 200;
  area.clientHeight = 70;
  questions[1].onclick();
  assert.equal(area.scrollTop, 90);
  assert.equal(questions[1].attributes['aria-current'], 'true');
  area.scrollTop = 0;
  area.onscroll();
  assert.equal(questions[0].attributes['aria-current'], 'true');
  assert.equal(questions[1].attributes['aria-current'], 'false');
});

test('工作台选择和切换只影响新题，转写队列、并行回答和历史各自保留语种', async () => {
  let answer;
  const requests = [];
  const { context, elements } = await workspace({
    onAnswer(callback) { answer = callback; },
    async transcribe(_pcm, { id }) {
      return { text: '重试时 how do you prevent duplicate writes?', language: 'Chinese', requestId: id };
    },
    async ask(question, options) { requests.push({ question, ...options }); },
  });
  context.languages = require('../src/interview-languages.cjs').INTERVIEW_LANGUAGES;
  const run = code => vm.runInContext(code, context);
  run(`config = { practice: { answerSkill: 'custom' }, asr: {ready: true} };
    answerSkills = [{ id:'custom', name:'自定义' }];
    showBusiness({username:'student'}); buildLanguageOptions(languages); $('auto-ask').checked = true;`);
  const buttons = elements.get('language-options').children;
  const choose = code => buttons.find(item => item.dataset.language === code).onclick();
  assert.equal(buttons.length, 30);
  assert.equal(elements.get('chinese-option').hidden, true);
  choose('en');
  assert.equal(buttons[1].attributes['aria-pressed'], 'true');
  assert.equal(elements.get('show-chinese').checked, true);
  run("showBusiness({username:'student', interview:{interview_session_id:'demo'}})");
  const submit = () => run("newSegment(new Int16Array(16).buffer, 'system')");
  submit();
  elements.get('show-chinese').checked = false;
  submit();
  choose('ja');
  submit();
  choose('zh');
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(requests.map(req => [req.language, req.chinese]), [['en', true], ['en', false], ['ja', true]]);
  const [first, second, third] = requests;
  const card = item => run('answerCards').get(item.id);
  const firstMeaning = elements.get('meaning-' + first.id);
  const thirdMeaning = elements.get('meaning-' + third.id);
  assert.equal(firstMeaning.hidden, true);
  answer({ id: first.id, type: 'delta', lineKind: 'meaning', delta: '如何防止' });
  assert.equal(firstMeaning.hidden, false);
  assert.equal(firstMeaning.children.join(''), '如何防止');
  answer({ id: third.id, type: 'delta', lineKind: 'meaning', delta: '另一个问题' });
  answer({ id: first.id, type: 'delta', delta: '重复写入？' });
  answer({ id: third.id, type: 'delta', lineKind: 'target', delta: '\nタスクIDを使います。' });
  answer({ id: second.id, type: 'delta', delta: 'Use a key.' });
  answer({ id: first.id, type: 'delta', lineKind: 'target', delta: '\nUse' });
  answer({ id: first.id, type: 'delta', delta: ' an ID.' });
  answer({ id: first.id, type: 'delta', lineKind: 'translation', delta: '\n使用 ID。' });
  assert.equal(card(first).body.children[1].children.join(''), 'Use an ID.');
  assert.equal(card(second).content, 'Use a key.');
  assert.equal(card(third).body.children[1].lang, 'ja');
  assert.equal(firstMeaning.children.join(''), '如何防止重复写入？');
  assert.equal(thirdMeaning.children.join(''), '另一个问题');
  assert.equal(elements.get('meaning-' + second.id).hidden, true);
  assert.equal(elements.get('transcript-' + first.id).textContent, first.question);
  answer({ id: first.id, type: 'done' });
  answer({ id: first.id, type: 'delta', delta: '过期分片' });
  answer({ id: third.id, type: 'error', message: '网络中断' });
  assert.equal(card(third).content, '另一个问题\nタスクIDを使います。');
  assert.equal(card(first).content, '如何防止重复写入？\nUse an ID.\n使用 ID。');
  context.saved = { text: first.question, answer: card(first).content,
    presentation: { code: 'en', chinese: true, kinds: ['meaning','target','translation'] } };
  run("historySession = { questions: {children: []} }; showHistoryQuestion(saved)");
  assert.equal(elements.get('history-language').textContent, '英语 · 中文对照');
  assert.equal(elements.get('history-answer').children[2].textContent, '使用 ID。');
  choose('ko');
  run("showBusiness({username:'student'})");
  assert.equal(elements.get('language-name').textContent, '中文');
  assert.equal(elements.get('chinese-option').hidden, true);
});

test('手动提问把外语陈述的中文意思配回原话，中文或关闭对照时保持原样', async () => {
  let answer;
  const { context, elements } = await workspace({
    onAnswer(callback) { answer = callback; }, async ask() {},
  });
  context.languages = require('../src/interview-languages.cjs').INTERVIEW_LANGUAGES;
  vm.runInContext(`config = { practice: { answerSkill: 'test' }, asr: {ready:true} };
    answerSkills = [{ id:'test', name:'测试' }]; buildLanguageOptions(languages);
    showBusiness({username:'student', interview:{}});
    for (const id of ['enabled', 'disabled', 'zh']) {
      const row = transcriptCard('system', 16000);
      showTranscription(row, { text: "Let's imagine you are applying for a new job.", requestId: id, elapsedMs: 1 }, id);
      chooseLanguage(id === 'zh' ? 'zh' : 'en');
      if (id === 'disabled') $('show-chinese').checked = false;
      row.ask.onclick();
    }`, context);
  for (const id of ['enabled', 'disabled', 'zh']) {
    answer({ id, type: 'delta', lineKind: 'meaning', delta: '假设你正在申请一份新工作。' });
    answer({ id, type: 'delta', lineKind: 'target', delta: '\nSure.' });
    answer({ id, type: 'done' });
    const el = elements.get('meaning-' + id);
    assert.equal(el.hidden, id !== 'enabled');
    assert.equal(el.children.join(''), id === 'enabled' ? '假设你正在申请一份新工作。' : '');
  }
});

test('本机转写期间启用或切换自动提问不补发旧片段，可手动重提失败的问题', async () => {
  const requests = [];
  let onAnswer, count = 0;
  const { context, elements } = await workspace({
    onAnswer(callback) { onAnswer = callback; },
    async transcribe() { return { text: '片段' + ++count, elapsedMs: 1 }; },
    async ask(question, { id }) { requests.push({ question, id }); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config = {practice:{answerSkill:'test'}}; answerSkills = [{id:'test',name:'测试'}];" +
    "showBusiness({local:true,interview:{interview_session_id:'local'}}); cloudEnabled = true");
  const segment = () => run("newSegment(new Int16Array(16).buffer, 'microphone')");
  const toggle = enabled => run("$('auto-ask').checked = " + enabled + "; $('auto-ask').onchange()");
  segment();
  toggle(true);
  segment();
  toggle(false);
  toggle(true);
  segment();
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(requests.map(item => item.question), ['片段3']);
  onAnswer({ type: 'error', id: requests[0].id, message: '请求失败' });
  const ask = elements.get('segments').children[0].children.at(-1).children[1];
  assert.equal(ask.textContent, '重新提问');
  ask.onclick();
  assert.deepEqual(requests[1], requests[0]);
});

test('本机自动提问在断句时记录资料选择，手动提问按点击时的选择，关闭后不再附带', async () => {
  const requests = [];
  const documents = [{ name: '项目', text: '项目正文' }];
  const { context, elements } = await workspace({
    async listMaterials() { return { documents }; },
    async enableMaterials(enabled) { return { documents, activeId: enabled ? 'current' : undefined }; },
    async transcribe() { return { text: '讲讲这个项目', elapsedMs: 1 }; },
    async ask(_text, options) { requests.push(options); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config = {practice:{answerSkill:'test'}}; answerSkills = [{id:'test',name:'测试'}];" +
    "showBusiness({local:true,interview:{interview_session_id:'local'}}); cloudEnabled = true; window.MaterialsUI.setCloud(true)");
  await run('window.MaterialsUI.init()');
  const toggle = async value => {
    const box = elements.get('materials-home-enabled');
    box.checked = value;
    await box.onchange();
    assert.equal(elements.get('materials-enabled').checked, value);
  };
  const segment = () => run("newSegment(new Int16Array(16).buffer, 'microphone')");
  segment();
  await Promise.all(run('transcriptionQueues.values()'));
  await toggle(true);
  elements.get('segments').children[0].children.at(-1).children[1].onclick();
  run("$('auto-ask').checked=true");
  segment();
  await Promise.all(run('transcriptionQueues.values()'));
  await toggle(false);
  segment();
  await toggle(true);
  await Promise.all(run('transcriptionQueues.values()'));
  assert.deepEqual(requests.map(r => r.materialsId), ['current', 'current', undefined]);
});

test('原生会话需资料与连续对话同时开启才预读，清空后不显示旧结果，切换方式立即撤销', async () => {
  const documents = [{ name: '简历', text: '项目' }];
  const calls = [];
  const { context, elements } = await workspace({
    async listMaterials() { return { documents }; },
    async enableMaterials(enabled) { return { documents, activeId: enabled ? 'selected' : undefined }; },
    prepareMaterials(id, conversation) {
      const pending = Promise.withResolvers();
      calls.push({ id, conversation, pending });
      return pending.promise;
    },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("cloudEnabled = true; $('materials-mode').value='native'; window.MaterialsUI.setCloud(true, 'codex')");
  await run('window.MaterialsUI.init()');
  assert.equal(run('questionOptions().nativeSession'), true);
  const enabled = elements.get('materials-enabled');
  enabled.checked = true;
  await enabled.onchange();
  assert.equal(calls.length, 0);
  run("renderConversation('one');renderConversation('one');renderConversation('two')");
  assert.deepEqual(calls.map(c => [c.id, c.conversation]), [['selected', 'one'], ['selected', 'two']]);
  const status = elements.get('materials-state');
  calls[0].pending.resolve({ count: 1 });
  await Promise.resolve();
  assert.match(status.textContent, /正在预读/);
  calls[1].pending.resolve({ count: 1 });
  await Promise.resolve();
  assert.match(status.textContent, /已读 1\/1/);
  await run("$('materials-mode').value='smart'; $('materials-mode').onchange()");
  assert.equal(run('questionOptions().nativeSession'), undefined);
  assert.equal(enabled.checked, false);
  assert.doesNotMatch(status.textContent, /已读/);
});

test('本机连续对话适用于手动和自动提问，清空后使用新上下文，换场自动关闭', async () => {
  const calls = [];
  let generation = 0, answer;
  const { context, elements } = await workspace({
    onAnswer(fn) { answer = fn; },
    async resetConversation(enabled) { return enabled ? 'context-' + ++generation : undefined; },
    async transcribe() { return { text: '追问', elapsedMs: 1 }; },
    async ask(text, options) { calls.push(options); },
  }, true);
  const run = code => vm.runInContext(code, context);
  run("config = {practice:{answerSkill:'test'}}; answerSkills = [{id:'test',name:'测试'}];" +
    "showBusiness({local:true,interview:{interview_session_id:'a'}}); cloudEnabled=true; renderConversation()");
  const box = elements.get('conversation-enabled');
  assert.equal(box.checked, false);
  box.checked = true;
  await box.onchange();
  const segment = async () => {
    run("newSegment(new Int16Array(16).buffer, 'microphone')");
    await Promise.all(run('transcriptionQueues.values()'));
  };
  await segment();
  elements.get('segments').children[0].children.at(-1).children[1].onclick();
  answer({ id: calls[0].id, type: 'done' });
  run("$('auto-ask').checked=true");
  await segment();
  answer({ id: calls[1].id, type: 'start', historyCount: 1 });
  assert.match(run('Array.from(automaticAnswers.values())[0].tag.textContent'), /前文 1 题/);
  await elements.get('conversation-clear').onclick();
  await segment();
  assert.deepEqual(calls.map(c => c.conversationId), ['context-1', 'context-1', 'context-2']);
  run("showBusiness({local:true})");
  assert.equal(box.checked, false);
  assert.equal(run('questionOptions().conversationId'), undefined);
});

test('转写期间换场，旧场次的问题不会自动投到新场次', async () => {
  const finished = Promise.withResolvers(), started = Promise.withResolvers();
  const requests = [];
  const { context } = await workspace({
    transcribe() { started.resolve(); return finished.promise; },
    async ask(question) { requests.push(question); },
  });
  const run = code => vm.runInContext(code, context);
  run(`config = {practice:{answerSkill:'test'}, asr:{ready:true}};
    answerSkills = [{id:'test',name:'测试'}];
    showBusiness({username:'student',interview:{interview_session_id:'a'}});
    $('auto-ask').checked=true; chooseLanguage('ja');
    newSegment(new Int16Array(16).buffer, 'system');`);
  await started.promise;
  run("showBusiness({username:'student',interview:{interview_session_id:'b'}})");
  finished.resolve({ text: '以前的提问', requestId: 'asr-a' });
  await Promise.all(run('transcriptionQueues.values()'));
  assert.equal(requests.length, 0);
  assert.equal(run('automaticAnswers.size'), 0);
  assert.equal(run('interviewLanguage'), 'zh');
});

test('手动排队时按点击时的语言提交，前题结束不重新读取设置', async () => {
  let answer;
  const requests = [];
  const { context } = await workspace({
    onAnswer(callback) { answer = callback; },
    async ask(_question, options) { requests.push({ ...options }); },
  });
  context.languages = require('../src/interview-languages.cjs').INTERVIEW_LANGUAGES;
  vm.runInContext(`config = { practice: { answerSkill: 'test' }, asr:{ready:true} };
    answerSkills = [{ id:'test', name:'测试' }]; buildLanguageOptions(languages);
    showBusiness({username:'student', interview:{}});
    chooseLanguage('de'); enqueueQuestion('Wie?', '1', 'de', document.createElement('button'));
    chooseLanguage('fr'); enqueueQuestion('Pourquoi?', '2', 'fr', document.createElement('button'));
    chooseLanguage('zh');`, context);
  assert.equal(requests.length, 1);
  answer({ type: 'done', id: 'de' });
  assert.deepEqual(requests.map(item => item.language), ['de', 'fr']);
});

test('断句后提交一次转写，显示文字后再请求回答', async () => {
  let answer;
  const submitted = [], asked = [];
  const text = 'Redis 为什么快？';
  const { context, elements } = await workspace({
    onAnswer(callback) { answer = callback; },
    async transcribe(pcm, { id }) {
      submitted.push({ bytes: pcm.byteLength, id });
      return { text, requestId: 'asr-1', elapsedMs: 20 };
    },
    async ask(question, options) {
      assert.equal(elements.get('segments').children[0].children[1].textContent, question);
      asked.push({ question, ...options });
    },
  });
  vm.runInContext("config = {practice:{threshold:0.015, silenceMs:500, answerSkill:'test'}, asr:{ready:true}}; answerSkills = [{id:'test', name:'测试'}]; showBusiness({username:'student', interview:{}})", context);
  context.document.getElementById('auto-ask').checked = true;
  context.document.getElementById('source').value = 'system';
  await elements.get('capture').onclick();
  vm.runInContext('for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)', context);
  assert.equal(submitted.length, 0);
  vm.runInContext('for (let i = 0; i < 5; i++) capture.segmenter.push(new Int16Array(1600), 0)', context);
  await Promise.all(vm.runInContext('transcriptionQueues.values()', context));
  assert.equal(submitted.length, 1);
  const [{ bytes, id }] = submitted;
  assert.equal(bytes, 8 * 3200);
  assert.deepEqual(asked, [{ question: text, id, requestId: 'asr-1' }]);
  answer({ type: 'error', id, message: '回答服务忙' });
  assert.equal(elements.get('segments').children[0].children[1].textContent, text);

  context.document.getElementById('auto-ask').checked = false;
  vm.runInContext("newSegment(new Int16Array(1600).buffer, 'system')", context);
  await Promise.all(vm.runInContext('transcriptionQueues.values()', context));
  assert.equal(asked.length, 1);
  const manual = elements.get('segments').children[0].children.at(-1).children[1];
  assert.equal(manual.textContent, '用这句提问');
  manual.onclick();
  assert.deepEqual(asked[1], { question: text, id: submitted[1].id, requestId: 'asr-1' });
  assert.equal(manual.textContent, '查看回答');
});

test('结束面试时停止采集，不把尚未提交的尾段送去转写', async () => {
  let transcriptions = 0, endings = 0;
  const { context, elements } = await workspace({
    async transcribe() { transcriptions++; return { text: '尾段', requestId: 'asr-tail', elapsedMs: 10 }; },
    async endInterview() { endings++; return { username: 'student' }; },
  });
  vm.runInContext("config = {practice:{threshold:0.015, silenceMs:500}, asr:{ready:true}}; showBusiness({username:'student', interview:{}})", context);
  context.document.getElementById('source').value = 'system';
  await elements.get('capture').onclick();
  vm.runInContext('for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)', context);
  await elements.get('interview-end').onclick();
  await Promise.all(vm.runInContext('transcriptionQueues.values()', context));
  assert.equal(endings, 1);
  assert.equal(transcriptions, 0);
  assert.equal(elements.get('capture-state').textContent, '已停止');
});

test('持久会话第一次点击智能复盘才发起，追问按场追加，切换页面不重复生成', async () => {
  const entry = { id: 'scene', startedAt: 0, endedAt: 1, questionCount: 2 };
  const record = { ...entry, chat: [], questions: [
    { transcript: '题目', presentation: { speaker: 'interviewer' } },
    { transcript: '实际发言', presentation: { speaker: 'candidate' } },
  ] };
  const requests = [];
  const { elements, context } = await workspace({
    async listInterviewRecords() { return { entries: [entry], storageBytes: 10 }; },
    async getInterviewRecord() { return record; },
    async analyze(input) {
      requests.push(input);
      return input.kind === 'review' ? '首次复盘[片段2]' : '具体建议';
    },
  }, true);
  await vm.runInContext('cloudState = {persistent: true}; openInterviewHistory()', context);
  assert.equal(requests.length, 0);
  const click = () => elements.get('history-review-tab').onclick();
  await Promise.all([click(), click()]);
  assert.equal(record.review, '首次复盘[片段2]');
  assert.equal(elements.get('history-composer').hidden, false);
  elements.get('history-input').value = '继续说';
  await elements.get('history-composer').onsubmit({ preventDefault() {} });
  assert.equal(record.chat[0].answer, '具体建议');
  elements.get('history-talk-tab').onclick();
  assert.equal(elements.get('history-composer').hidden, true);
  await click();
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    { kind: 'review', id: 'scene' }, { kind: 'followUp', id: 'scene', text: '继续说' },
  ]);
});
