const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { loadConfig, normalizeHotwords } = require('../src/core.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const configFile = process.argv[2] || path.join(root, 'local-data/config.local.json');
  const { asr } = await loadConfig(configFile);
  const credentialsDir = process.argv[3] || path.join(root, 'local-data/asr-users');
  const credentials = await Promise.all([1, 2, 3].map(async number => {
    const file = path.join(credentialsDir, `member-${number}.json`);
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    assert(typeof value.api_key === 'string' && value.api_key, '个人接入文件缺少 api_key');
    return value;
  }));
  assert(asr.baseUrl && asr.apiKey, '请先配置本项目 Qwen3-ASR 服务的地址和服务密钥');
  assert.equal(asr.model, 'Qwen/Qwen3-ASR-1.7B', '本脚本验证本项目 Qwen3-ASR 服务的返回契约');
  const cases = [
    { client: 'A', keyIndex: 0, file: 'question-1.wav', hotwords: 'Python\n列表\n元组', terms: ['Python'] },
    { client: 'B', keyIndex: 1, file: 'technical-terms.wav', hotwords: 'MySQL\nRedis\n事务隔离级别', terms: ['MySQL', 'Redis'] },
    { client: 'C', keyIndex: 2, file: 'question-1.wav', hotwords: '', terms: ['Python'] },
  ];
  const audio = new Map(await Promise.all([...new Set(cases.map(item => item.file))].map(async file => [file, await fs.readFile(path.join(root, 'tests/fixtures', file))])));
  const startedAt = new Date().toISOString();
  const batchStart = performance.now();

  async function request(sample) {
    const body = new FormData();
    body.append('model', asr.model);
    body.append('response_format', 'json');
    body.append('file', new Blob([audio.get(sample.file)], { type: 'audio/wav' }), sample.file);
    const words = normalizeHotwords(sample.hotwords);
    if (words) body.append('prompt', `The following words may appear in the audio: ${words.split('\n').join(', ')}`);
    const start = performance.now();
    const response = await fetch(`${asr.baseUrl}/audio/transcriptions`, {
      method: 'POST', headers: { Authorization: `Bearer ${credentials[sample.keyIndex].api_key}` }, body,
      signal: AbortSignal.timeout(90000),
    });
    assert.equal(response.status, 200, `客户端 ${sample.client} 返回 HTTP ${response.status}`);
    const data = await response.json();
    assert.equal(typeof data.text, 'string', '服务没有返回识别文字');
    assert(data.text.trim(), '服务返回了空白识别结果');
    assert.match(data.context_sha256, /^[a-f0-9]{64}$/, '服务没有返回有效的上下文摘要');
    const termsRecognized = Object.fromEntries(sample.terms.map(term => [term, data.text.toLowerCase().includes(term.toLowerCase())]));
    return {
      client: sample.client, file: sample.file, personalHotwords: Boolean(words),
      submittedAfterMs: Math.round(start - batchStart), text: data.text, termsRecognized,
      elapsedMs: Math.round(performance.now() - start), serverElapsedMs: data.elapsed_ms,
      queueMs: data.queue_ms, inferenceMs: data.inference_ms, batchSize: data.batch_size,
      contextSha256: data.context_sha256,
    };
  }

  const settled = await Promise.allSettled(cases.map(request));
  const results = settled.map((result, index) => result.status === 'fulfilled'
    ? { completed: true, ...result.value }
    : { completed: false, client: cases[index].client, error: result.reason.message });
  const concurrentCompletedAfterMs = Math.round(performance.now() - batchStart);
  let cleanContextRecheck, isolationPassed = false;
  if (results.every(result => result.completed)) {
    cleanContextRecheck = await request({ ...cases[2], client: 'C-followup' });
    isolationPassed = new Set(results.map(result => result.contextSha256)).size === 3
      && cleanContextRecheck.contextSha256 === results[2].contextSha256;
  }
  const passed = results.every(result => result.completed && Object.values(result.termsRecognized).every(Boolean))
    && isolationPassed && Object.values(cleanContextRecheck.termsRecognized).every(Boolean);
  const report = {
    startedAt, model: asr.model, simulatedClients: cases.length,
    source: '同一台电脑同时发送三份合成音频；不等于三台真实客户端的持续使用压测',
    concurrentCompletedAfterMs, results, cleanContextRecheck, isolationPassed, passed,
  };
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs/asr-sharing-test.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  assert(passed, '共享识别检查未全部通过，详见 logs/asr-sharing-test.json');
})().catch(error => { console.error(`共享识别测试未通过：${error.message}`); process.exitCode = 1; });
