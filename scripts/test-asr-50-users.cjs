// Uses 50 distinct temporary identities against an existing, unchanged ASR API.
// Credentials are read locally and never included in the report or command line.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (index % 2 === 0) pairs.push([value.replace(/^--/, ''), all[index + 1]]);
  return pairs;
}, []));
for (const name of ['url', 'credentials', 'fixtures', 'output', 'label']) {
  if (!options[name]) throw new Error(`Missing --${name}`);
}
const endpoint = new URL(options.url);
if (endpoint.protocol !== 'http:') throw new Error('This internal benchmark requires an HTTP endpoint');
const users = JSON.parse(fs.readFileSync(options.credentials, 'utf8')).users;
if (users.length !== 50 || new Set(users.map(user => user.user_id)).size !== 50 ||
    new Set(users.map(user => user.api_key)).size !== 50) throw new Error('Expected 50 distinct user IDs and keys');
const agent = new http.Agent({ keepAlive: true, maxSockets: 100, maxFreeSockets: 100 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const fixtures = [
  { name: 'question-1.wav', seconds: 4.205, terms: ['Python'], prompt: 'The following words may appear in the audio: Python, 列表, 元组' },
  { name: 'technical-terms.wav', seconds: 6.52, terms: ['MySQL', 'Redis'], prompt: 'The following words may appear in the audio: MySQL, Redis, 事务隔离级别' },
].map(fixture => {
  const boundary = 'InterviewMateLoadTestBoundary';
  const fields = { model: 'Qwen/Qwen3-ASR-1.7B', response_format: 'json', prompt: fixture.prompt };
  const chunks = Object.entries(fields).map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fixture.name}"\r\nContent-Type: audio/wav\r\n\r\n`),
    fs.readFileSync(path.join(options.fixtures, fixture.name)), Buffer.from(`\r\n--${boundary}--\r\n`));
  return { ...fixture, body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
});

function call(route, user, fixture) {
  return new Promise(resolve => {
    const started = performance.now();
    const headers = user ? { Authorization: `Bearer ${user.api_key}` } : {};
    if (fixture) Object.assign(headers, { 'Content-Type': fixture.contentType, 'Content-Length': fixture.body.length });
    const request = http.request(new URL(route, endpoint), { agent, method: fixture ? 'POST' : 'GET', headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', error => resolve({ status: 0, http_ms: performance.now() - started, transport_error: error.code || error.name }));
      response.on('end', () => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { body = { detail: { code: 'invalid_json_response' } }; }
        resolve({ status: response.statusCode, http_ms: performance.now() - started, body });
      });
    });
    request.setTimeout(20000, () => request.destroy(Object.assign(new Error('Client timeout'), { code: 'CLIENT_TIMEOUT' })));
    request.on('error', error => resolve({ status: 0, http_ms: performance.now() - started, transport_error: error.code || error.name }));
    request.end(fixture?.body);
  });
}

const report = { started_at: new Date().toISOString(), label: options.label, origin: endpoint.origin,
  distinct_users: 50, inference_configuration_changed: false, retry_count: 0,
  fixtures: fixtures.map(({ name, seconds, body }) => ({ name, seconds, multipart_bytes: body.length })),
  scenarios: [], health_samples: [] };
const distribution = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99, 100].map(p => [`p${p}`, sorted.length ? Math.round(sorted[Math.ceil(sorted.length * p / 100) - 1] * 10) / 10 : null]));
};
const counts = values => values.reduce((result, value) => { result[String(value)] = (result[String(value)] || 0) + 1; return result; }, {});
const persist = () => fs.writeFileSync(options.output, JSON.stringify(report, null, 2) + '\n');

async function scenario(name, rounds, staggered) {
  const base = performance.now();
  const tasks = [];
  for (let round = 0; round < rounds; round++) {
    for (let index = 0; index < users.length; index++) {
      const scheduled = round * 6000 + (staggered ? index * 120 : 0);
      tasks.push((async () => {
        await sleep(base + scheduled - performance.now());
        const dispatched = performance.now() - base;
        const fixture = fixtures[(index + round) % fixtures.length];
        const result = await call('/v1/audio/transcriptions', users[index], fixture);
        const body = result.body || {};
        const text = body.text || '';
        return { user_id: users[index].user_id, round, fixture: fixture.name,
          scheduled_ms: scheduled, dispatch_ms: Math.round(dispatched * 10) / 10,
          dispatch_lag_ms: Math.round((dispatched - scheduled) * 10) / 10,
          status: result.status, http_ms: Math.round(result.http_ms * 10) / 10,
          error_code: body.detail?.code || result.transport_error || (result.status === 200 ? null : 'http_error'),
          request_id: body.request_id, response_user_id: body.user_id,
          server_elapsed_ms: body.elapsed_ms, queue_ms: body.queue_ms, inference_ms: body.inference_ms,
          batch_size: body.batch_size, terms_passed: result.status === 200 && fixture.terms.every(term => text.toLowerCase().includes(term.toLowerCase())),
          text: result.status === 200 ? text : undefined };
      })());
    }
  }
  const samples = await Promise.all(tasks);
  const duration = performance.now() - base;
  const successes = samples.filter(sample => sample.status === 200);
  const good = successes.filter(sample => sample.terms_passed);
  const summary = { name, offered_requests: samples.length, distinct_users: new Set(samples.map(sample => sample.user_id)).size,
    rounds, per_user_period_ms: rounds > 1 ? 6000 : null, stagger_interval_ms: staggered ? 120 : 0,
    nominal_seconds: rounds > 1 ? rounds * 6 : null, observed_seconds: Math.round(duration) / 1000,
    successes: successes.length, terms_passed: good.length, success_rate: successes.length / samples.length,
    correct_within_2000ms: good.filter(sample => sample.http_ms <= 2000).length,
    http_statuses: counts(samples.map(sample => sample.status)), errors: counts(samples.filter(sample => sample.status !== 200).map(sample => sample.error_code)),
    successful_http_ms: distribution(successes.map(sample => sample.http_ms)),
    failed_http_ms: distribution(samples.filter(sample => sample.status !== 200).map(sample => sample.http_ms)),
    queue_ms: distribution(successes.map(sample => sample.queue_ms)), inference_ms: distribution(successes.map(sample => sample.inference_ms)),
    dispatch_lag_ms: distribution(samples.map(sample => sample.dispatch_lag_ms)), batch_sizes: counts(successes.map(sample => sample.batch_size)),
    observed_successful_requests_per_second: successes.length / (duration / 1000),
    nominal_successful_requests_per_second: rounds > 1 ? successes.length / (rounds * 6) : null };
  report.scenarios.push({ ...summary, samples });
  persist();
  console.log(JSON.stringify(summary));
}

(async () => {
  let monitor;
  try {
    const before = await call('/health');
    if (before.status !== 200 || before.body?.status !== 'ready' || before.body.scheduler.queued || before.body.scheduler.running) {
      throw new Error('Service must be ready and idle before the benchmark');
    }
    report.health_before = before.body;
    await Promise.all(Array.from({ length: 50 }, () => call('/health')));
    for (let index = 0; index < 3; index++) {
      const warmup = await call('/v1/audio/transcriptions', users[index], fixtures[index % 2]);
      if (warmup.status !== 200) throw new Error(`Warmup failed: HTTP ${warmup.status}`);
    }
    monitor = setInterval(async () => {
      const result = await call('/health');
      report.health_samples.push({ at: new Date().toISOString(), status: result.status,
        http_ms: Math.round(result.http_ms), scheduler: result.body?.scheduler });
    }, 1000);
    await scenario('50_users_synchronized_burst', 1, false);
    await sleep(1500);
    await scenario('50_users_staggered_every_6_seconds', 10, true);
    report.health_after = (await call('/health')).body;
    report.finished_at = new Date().toISOString();
    persist();
    console.log(JSON.stringify({ health_after: report.health_after, output: options.output }));
    if (report.health_after?.scheduler?.queued || report.health_after?.scheduler?.running) process.exitCode = 2;
  } finally {
    clearInterval(monitor);
    agent.destroy();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
