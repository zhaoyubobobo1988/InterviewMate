// Two real upstream calls: one manual knowledge answer and one audio→answer.
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const { loadConfig, hasServiceConfig } = require('../src/core.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const { asr } = await loadConfig(path.join(root, 'local-data/config.local.json'));
  if (!hasServiceConfig(asr)) throw new Error('请先配置 InterviewMate 服务和个人访问密钥');
  const client = new ServerAnswers();
  const context = {
    systemPrompt: '用中文自然口述，一两句话直接回答；不要编造经历。', styleName: '简短直答',
    knowledge: { enabled: true, strict: true, topK: 5, chunks: [{ collectionId: 'test-project', collectionName: '测试项目', documentId: 'test-redis', title: '纸鹤项目', chunk: 1, text: '纸鹤项目的 Redis 缓存有效期为 47 分钟。' }] },
  };
  const report = { startedAt: new Date().toISOString(), endpoint: asr.baseUrl, tests: [] };
  async function run(name, invoke) {
    const start = performance.now(), events = [];
    await invoke(event => events.push({ ...event, clientMs: Math.round(performance.now() - start) }));
    assert.equal(events.at(-1).type, 'done');
    const answer = events.filter(event => event.type === 'delta').map(event => event.delta).join('');
    assert(answer.trim(), '应返回非空回答');
    const result = { name, firstTextMs: events.find(event => event.type === 'delta')?.clientMs, totalMs: Math.round(performance.now() - start), answer, events };
    report.tests.push(result);
    return result;
  }
  const manual = await run('手动问题与知识来源', onEvent => client.answer(asr, context, '纸鹤项目 Redis 缓存有效期是多少？', onEvent, AbortSignal.timeout(90000)));
  assert.match(manual.answer, /47/);
  assert.equal(manual.events.find(event => event.type === 'knowledge').sources[0].documentId, 'test-redis');
  const wav = await fs.readFile(path.join(root, 'tests/fixtures/question-1.wav'));
  let pcm;
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  for (let offset = 12; offset + 8 <= wav.length;) {
    const length = wav.readUInt32LE(offset + 4), start = offset + 8;
    if (wav.toString('ascii', offset, offset + 4) === 'fmt ') {
      assert.equal(wav.readUInt16LE(start), 1); assert.equal(wav.readUInt16LE(start + 2), 1);
      assert.equal(wav.readUInt32LE(start + 4), 16000); assert.equal(wav.readUInt16LE(start + 14), 16);
    }
    if (wav.toString('ascii', offset, offset + 4) === 'data') pcm = wav.subarray(start, start + length);
    offset = start + length + length % 2;
  }
  assert(pcm?.length);
  const voice = await run('自动音频识别并回答', onEvent => client.voice(asr, { ...context, knowledge: { enabled: false, strict: false, topK: 5, chunks: [] } }, pcm, onEvent, AbortSignal.timeout(90000)));
  assert.equal(voice.events[0].type, 'transcript');
  assert.match(voice.events[0].text, /列表|元组/);
  assert.match(voice.answer, /列表|元组/);
  report.completed = true;
  await fs.writeFile(path.join(root, 'logs/answers-live-test.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report.tests.map(({ name, firstTextMs, totalMs, answer, events }) => ({ name, firstTextMs, totalMs, answer, transcriptMs: events.find(event => event.type === 'transcript')?.clientMs, eventCount: events.length })), null, 2));
})().catch(error => { console.error(`服务端回答验证失败：${error.message}`); process.exitCode = 1; });
