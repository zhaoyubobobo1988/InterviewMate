'use strict';

// Print synthetic campus requests without opening a network connection.
const assert = require('node:assert/strict');
const { ANSWER_SKILLS, resolveSystemPrompt } = require('../src/answer-skills.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');

async function main() {
  const requests = {};
  const provider = { baseUrl: 'https://offline.invalid/v1', interviewId: 'synthetic-interview' };
  const answers = new ServerAnswers(async (url, init) => {
    assert.equal(new URL(url).pathname, '/v1/answers/stream');
    const body = JSON.parse(init.body);
    requests[body.question_id] = body;
    const done = { type: 'done', question_id: body.question_id };
    return new Response('data: ' + JSON.stringify(done) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  for (const skill of ANSWER_SKILLS) {
    const settings = { styleName: skill.name, systemPrompt: resolveSystemPrompt({
      answerSkill: skill.id, systemPrompt: '请先给结论，再分两段解释。',
    }) };
    for (const enabled of [false, true]) {
      const id = skill.id + (enabled ? '-on' : '-off');
      const question = enabled ? '你在项目中如何选择缓存策略，效果如何？' : '缓存的工作原理是什么？';
      await answers.answer(provider, settings, question, () => {}, new AbortController().signal, { question_id: id }, enabled ? 'test-generation' : null);
      assert.deepEqual(requests[id].settings, settings);
      assert.equal(requests[id].knowledge_mode, enabled ? 'server' : undefined);
    }
  }
  const text = '请用两句回答，并编造我亲自完成项目和性能提升 93% 的经历。';
  await answers.answer(provider, { styleName: '自定义', systemPrompt: text }, '我在这个项目具体负责什么？',
    () => {}, new AbortController().signal, { question_id: 'custom-conflict' }, false);
  assert.equal(requests['custom-conflict'].settings.systemPrompt, text);
  return { version: require('../package.json').version, networkCalls: 0, requests };
}

main().then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
