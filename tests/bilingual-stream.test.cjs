const test = require('node:test');
const assert = require('node:assert/strict');
const { INTERVIEW_LANGUAGES, answerLanguage } = require('../src/interview-languages.cjs');
const { BilingualStream } = require('../src/bilingual-stream.cjs');
const { readEvents } = require('../src/server-answers.cjs');

test('30 种语言共用同一配置和长度限制，中文不重复显示', () => {
  assert.equal(new Set(INTERVIEW_LANGUAGES.map(item => item.code)).size, 30);
  for (const { code, name, english, promptName } of INTERVIEW_LANGUAGES) {
    assert.ok(name && english && promptName);
    const { suffix, presentation } = answerLanguage(code);
    assert.ok(('面试作答示范' + suffix).length <= 80);
    assert.equal(presentation.chinese, code !== 'zh');
    if (code !== 'zh') {
      assert.equal(suffix, ` · 用${promptName}作答 · 逐句中文对照`);
      assert.equal(answerLanguage(code, false).suffix, ` · 仅用${promptName}作答`);
    }
  }
  assert.deepEqual(answerLanguage('zh', true), { suffix: '', presentation: { code: 'zh', chinese: false } });
  assert.throws(() => answerLanguage('unknown'), /面试语言/);
  assert.throws(() => answerLanguage('en', 'false'), /对照/);
});

test('UTF-8、SSE 和行标记逐字节截断，第一句无需等待译文或结束事件', async () => {
  const stream = new BilingualStream();
  const fragments = ['[', 'Q', ']如何去重？\r', '\n[', 'A]', 'Use', ' an ID.\n[Z', ']使用 ID。\n[C]  save(id)'];
  const values = [...fragments.map(delta => ({ type: 'delta', delta })), { type: 'done' }];
  const body = new ReadableStream({
    start(controller) {
      for (const value of values) {
        for (const byte of Buffer.from('data: ' + JSON.stringify(value) + '\r\n\r\n')) controller.enqueue(Uint8Array.of(byte));
      }
      controller.close();
    },
  });
  let answer = '';
  await readEvents(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), event => {
    if (event.type === 'delta') stream.push(event.delta, delta => { answer += delta; });
    if (event.delta === 'Use') assert.equal(answer, '如何去重？\nUse');
  });
  assert.equal(answer, '如何去重？\nUse an ID.\n使用 ID。\n  save(id)');
  assert.deepEqual(stream.kinds, ['meaning', 'target', 'translation', 'code']);
});

test('缺标记和错序行降级为文本，截断保留已显示的内容', () => {
  const stream = new BilingualStream();
  let answer = '';
  for (const fragment of ['[Z]先出现的译文\n', 'plain [A] literal\n[', 'A]部分内容\n[Z']) {
    stream.push(fragment, delta => { answer += delta; });
  }
  assert.deepEqual(stream.kinds, ['plain', 'plain', 'target']);
  assert.equal(answer, '先出现的译文\nplain [A] literal\n部分内容');
});
