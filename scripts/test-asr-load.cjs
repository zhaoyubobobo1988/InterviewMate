const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { loadConfig, normalizeHotwords } = require('../src/core.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const { asr } = await loadConfig(process.argv[2] || path.join(root, 'local-data/config.local.json'));
  const credentialDir = process.argv[3] || path.join(root, 'local-data/asr-users');
  const cases = [
    { user: 'A', file: 'question-1.wav', hotwords: 'Python\n列表\n元组', terms: ['Python'] },
    { user: 'B', file: 'technical-terms.wav', hotwords: 'MySQL\nRedis\n事务隔离级别', terms: ['MySQL', 'Redis'] },
    { user: 'C', file: 'question-1.wav', hotwords: '', terms: ['Python'] },
  ];
  for (let index = 0; index < cases.length; index++) {
    cases[index].audio = await fs.readFile(path.join(root, 'tests/fixtures', cases[index].file));
    cases[index].key = JSON.parse(await fs.readFile(path.join(credentialDir, `member-${index + 1}.json`), 'utf8')).api_key;
    assert(typeof cases[index].key === 'string' && cases[index].key, 'Missing personal API key');
  }
  async function request(sample, key = sample.key) {
    const body = new FormData();
    body.append('model', asr.model); body.append('response_format', 'json');
    body.append('file', new Blob([sample.audio], { type: 'audio/wav' }), sample.file);
    const words = normalizeHotwords(sample.hotwords);
    if (words) body.append('prompt', `The following words may appear in the audio: ${words.split('\n').join(', ')}`);
    const start = performance.now();
    try {
      const response = await fetch(`${asr.baseUrl}/audio/transcriptions`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(10000),
      });
      const data = await response.json();
      return {
        user: sample.user, status: response.status, elapsedMs: Math.round(performance.now() - start),
        queueMs: data.queue_ms, inferenceMs: data.inference_ms, batchSize: data.batch_size,
        contextSha256: data.context_sha256, errorCode: data.detail?.code,
        termsPassed: response.ok && typeof data.text === 'string' && sample.terms.every(term => data.text.toLowerCase().includes(term.toLowerCase())),
      };
    } catch (error) {
      return { user: sample.user, status: 0, elapsedMs: Math.round(performance.now() - start), error: error.message, termsPassed: false };
    }
  }
  const startedAt = new Date().toISOString();
  const started = performance.now(), samples = [];
  // Ten synchronized bursts, six seconds apart. Fixed arrival times do not
  // silently reduce offered load when individual requests become slower.
  for (let round = 0; round < 10; round++) {
    const delay = started + round * 6000 - performance.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    samples.push(...await Promise.all(cases.map(sample => request(sample))));
    console.log(`Round ${round + 1}/10: ${samples.slice(-3).map(item => `${item.user} HTTP ${item.status} ${item.elapsedMs}ms batch=${item.batchSize ?? '-'}`).join(' | ')}`);
  }
  const remaining = started + 60000 - performance.now();
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
  const percentiles = values => {
    const sorted = [...values].sort((a, b) => a - b);
    return Object.fromEntries([50, 95, 99].map(percentile => [`p${percentile}`, sorted[Math.ceil(sorted.length * percentile / 100) - 1] ?? null]));
  };
  const successful = samples.filter(item => item.status === 200 && item.termsPassed);
  const repeatedUser = await Promise.all([0, 1, 2].map(() => request(cases[0])));
  const unauthorized = await request(cases[0], 'invalid-test-key');
  const legacy = await request(cases[0], asr.apiKey);
  const statusResponse = await fetch(`${asr.baseUrl}/asr/status`, { headers: { Authorization: `Bearer ${asr.apiKey}` }, signal: AbortSignal.timeout(10000) });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  const report = {
    startedAt, durationSeconds: 60, simulatedUsers: 3, scheduledRequests: 30,
    workload: '三位模拟用户每六秒同步提交一次既有合成 WAV，共十轮；不代表三台真人持续会议或更大并发容量',
    timing: '提交 HTTP 请求到收到文字，包含上传和网络，不包含客户端断句静音窗口',
    completed: successful.length, errors: samples.length - successful.length,
    within2Seconds: successful.filter(item => item.elapsedMs <= 2000).length,
    latencyMs: percentiles(successful.map(item => item.elapsedMs)),
    queueMs: percentiles(successful.map(item => item.queueMs)),
    inferenceMs: percentiles(successful.map(item => item.inferenceMs)),
    batchSizes: Object.fromEntries([1, 2, 3, 4].map(size => [size, successful.filter(item => item.batchSize === size).length])),
    users: Object.fromEntries(cases.map(sample => [sample.user, {
      completed: successful.filter(item => item.user === sample.user).length,
      latencyMs: percentiles(successful.filter(item => item.user === sample.user).map(item => item.elapsedMs)),
    }])),
    sameKeyBurstStatuses: repeatedUser.map(item => item.status), invalidKeyStatus: unauthorized.status,
    originalKeyStatus: legacy.status, schedulerAfter: status, samples,
  };
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs/asr-load-test.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ...report, samples: undefined }, null, 2));
  assert.equal(successful.length, 30, 'Some user requests failed or missed expected terms');
  // Network delivery can stagger this burst; the deterministic server-side
  // test verifies the limit while two jobs are actually still outstanding.
  assert.equal(unauthorized.status, 401); assert.equal(legacy.status, 200);
  assert.equal(status.queued, 0); assert.equal(status.running, 0);
})().catch(error => { console.error(`ASR load check failed: ${error.message}`); process.exitCode = 1; });
