const path = require('node:path');
const fs = require('node:fs/promises');
const { performance } = require('node:perf_hooks');
const { loadConfig, resolveSystemPrompt, hasServiceConfig } = require('../src/core.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');
const { KnowledgeStore } = require('../src/knowledge.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const config = await loadConfig(path.join(root, 'local-data', 'config.local.json'));
  if (!hasServiceConfig(config.asr)) throw new Error('请先配置 InterviewMate 服务和个人访问密钥');
  const question = '请用不超过80字说明 Python 列表和元组的主要区别。';
  const startedAt = new Date().toISOString(), start = performance.now();
  let answer = '', deltaCount = 0, firstTextMs, model;
  const knowledge = await KnowledgeStore.open(path.join(root, 'local-data/knowledge.json'));
  const context = { systemPrompt: resolveSystemPrompt(config.practice), styleName: '接口测试', knowledge: knowledge.forServer() };
  await new ServerAnswers().answer(config.asr, context, question, event => {
    if (event.type === 'start') model = event.model;
    if (event.type !== 'delta' || !event.delta) return;
    firstTextMs ??= Math.round(performance.now() - start);
    deltaCount++; answer += event.delta;
  }, AbortSignal.timeout(90000));
  if (!answer.trim()) throw new Error('请求完成，但没有收到非空回答');
  const result = { startedAt, endpoint: config.asr.baseUrl, model, question, answer, firstTextMs, totalMs: Math.round(performance.now() - start), deltaCount, completed: true };
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs', 'ai-live-test.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(`AI 测试未通过：${error.message}`); process.exitCode = 1; });
