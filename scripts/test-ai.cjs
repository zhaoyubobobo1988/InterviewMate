const path = require('node:path');
const fs = require('node:fs/promises');
const { performance } = require('node:perf_hooks');
const { loadConfig, resolveSystemPrompt, streamAnswer } = require('../src/core.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');
const { KnowledgeStore } = require('../src/knowledge.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const config = await loadConfig(path.join(root, 'local-data', 'config.local.json'));
  const question = '请用不超过80字说明 Python 列表和元组的主要区别。';
  const startedAt = new Date().toISOString(), start = performance.now();
  let answer = '', deltaCount = 0, emptyDeltaCount = 0, firstTextMs;
  const onDelta = delta => {
    if (!delta) { emptyDeltaCount++; return; }
    if (firstTextMs === undefined) firstTextMs = Math.round(performance.now() - start);
    deltaCount++; answer += delta;
  };
  if (config.ai.mode === 'server') {
    const knowledge = await KnowledgeStore.open(path.join(root, 'local-data/knowledge.json'));
    await new ServerAnswers().answer(config.ai, { systemPrompt: resolveSystemPrompt(config.practice), styleName: '接口测试', knowledge: knowledge.forServer() }, question, event => { if (event.type === 'delta') onDelta(event.delta); }, AbortSignal.timeout(90000));
  } else await streamAnswer(config.ai, question, resolveSystemPrompt(config.practice), onDelta, AbortSignal.timeout(90000));
  if (!answer.trim()) throw new Error('请求完成，但没有收到非空回答');
  const result = { startedAt, endpoint: config.ai.baseUrl, model: config.ai.model, question, answer, firstTextMs, totalMs: Math.round(performance.now() - start), deltaCount, emptyDeltaCount, completed: true };
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs', 'ai-live-test.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(`AI 测试未通过：${error.message}`); process.exitCode = 1; });
