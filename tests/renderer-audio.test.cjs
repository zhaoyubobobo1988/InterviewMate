const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

const { randomUUID } = require('node:crypto');

async function workspace(workbench = {}) {
  const elements = new Map();
  function element() {
    return {
      attributes: {}, style: {}, children: [], checked: false,
      setAttribute(name, value) { this.attributes[name] = value; },
      classList: { add() {}, remove() {}, toggle() {} },
      append(...children) { this.children.push(...children); },
      prepend(child) { this.children.unshift(child); },
      remove() {},
    };
  }
  const context = {
    window: { workbench: { onAnswer() {}, onBusinessState() {}, getConfig: () => new Promise(() => {}), ...workbench } },
    document: {
      getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      querySelectorAll: () => [], createElement: element,
    },
    Int16Array, Math, performance, clearTimeout, crypto: { randomUUID },
  };
  vm.createContext(context);
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/audio.js'), 'utf8'), context);
  // 使用真实收集/停止逻辑，只替换测试环境没有的硬件音源。
  context.window.AudioCapture = class extends context.window.AudioCapture { async start() {} };
  vm.runInContext(await fs.readFile(path.join(__dirname, '../src/ui/renderer.js'), 'utf8'), context);
  return { context, elements };
}

test('工作台按钮独立于自动提问：预先开启、采音中提交、继续自动分段和停止后复位', async () => {
  const { context, elements } = await workspace();
  vm.runInContext('config = {practice: {threshold: 0.015, silenceMs: 500}, asr: {ready: false}}', context);
  context.document.getElementById('source').value = 'microphone';
  elements.get('long-audio').onclick();
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'true');
  assert.equal(context.document.getElementById('auto-ask').checked, false);
  await elements.get('capture').onclick();
  assert.equal(elements.get('capture-label').textContent, '停止采音');
  vm.runInContext('for (let i = 0; i < 400; i++) capture.segmenter.push(new Int16Array(1600), i % 100 < 10 ? 0.1 : 0)', context);
  assert.equal(elements.has('segment-count'), false, '关闭自动提问也不影响长音频持续收集');
  elements.get('long-audio').onclick();
  assert.equal(elements.get('segment-count').textContent, 1);
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'false');
  assert.equal(elements.get('capture-label').textContent, '停止采音', '手动提交不停止后续采音');
  vm.runInContext('for (let i = 0; i < 8; i++) capture.segmenter.push(new Int16Array(1600), i < 3 ? 0.1 : 0)', context);
  assert.equal(elements.get('segment-count').textContent, 2);
  elements.get('long-audio').onclick();
  vm.runInContext('for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)', context);
  await elements.get('capture').onclick();
  assert.equal(elements.get('segment-count').textContent, 3);
  assert.equal(elements.get('long-audio').attributes['aria-pressed'], 'false');
  assert.equal(elements.get('capture-label').textContent, '开始面试');
  assert.equal(elements.get('segmentation-mode').textContent, '按停顿分句');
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
  vm.runInContext("config = {practice:{threshold:0.015, silenceMs:500, answerSkill:'test'}, asr:{ready:true}}; answerSkills = [{id:'test', name:'测试'}]", context);
  context.document.getElementById('auto-ask').checked = true;
  context.document.getElementById('source').value = 'system';
  await elements.get('capture').onclick();
  vm.runInContext('for (let i = 0; i < 3; i++) capture.segmenter.push(new Int16Array(1600), 0.1)', context);
  assert.equal(submitted.length, 0);
  vm.runInContext('for (let i = 0; i < 5; i++) capture.segmenter.push(new Int16Array(1600), 0)', context);
  await vm.runInContext('transcriptionQueue', context);
  assert.equal(submitted.length, 1);
  const [{ bytes, id }] = submitted;
  assert.equal(bytes, 8 * 3200);
  assert.deepEqual(asked, [{ question: text, id, requestId: 'asr-1' }]);
  answer({ type: 'error', id, message: '回答服务忙' });
  assert.equal(elements.get('segments').children[0].children[1].textContent, text);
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
  await vm.runInContext('transcriptionQueue', context);
  assert.equal(endings, 1);
  assert.equal(transcriptions, 0);
  assert.equal(elements.get('capture-state').textContent, '已停止');
});
