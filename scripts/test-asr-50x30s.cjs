// One synchronized burst: 50 distinct users, 50 distinct 30-second WAVs.
// Only talks to the supplied internal endpoint; never logs credentials.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (index % 2 === 0) pairs.push([value.replace(/^--/, ''), all[index + 1]]);
  return pairs;
}, []));
for (const name of ['url', 'credentials', 'input', 'output']) {
  if (!args[name]) throw new Error(`Missing --${name}`);
}
const endpoint = new URL(args.url);
if (endpoint.protocol !== 'http:') throw new Error('Expected the internal HTTP endpoint');
const users = JSON.parse(fs.readFileSync(args.credentials, 'utf8')).users;
const manifest = JSON.parse(fs.readFileSync(path.join(args.input, 'manifest.json'), 'utf8'));
if (users.length !== 50 || new Set(users.map(user => user.user_id)).size !== 50 ||
    new Set(users.map(user => user.api_key)).size !== 50) throw new Error('Expected 50 distinct user IDs and keys');
if (manifest.questions.length !== 50 || new Set(manifest.questions.map(item => item.id)).size !== 50) throw new Error('Expected 50 distinct questions');
const fixtures = manifest.questions.map(item => {
  const bytes = fs.readFileSync(path.join(args.input, item.audio_file));
  if (item.frames !== 480000 || item.duration_seconds !== 30 || bytes.length !== item.bytes ||
      crypto.createHash('sha256').update(bytes).digest('hex') !== item.sha256) throw new Error(`Invalid input ${item.id}`);
  const boundary = 'InterviewMateThirtySecondBenchmark';
  const prompt = 'The following words may appear in the audio: ' + item.hotwords.join(', ');
  const fields = { model: 'Qwen/Qwen3-ASR-1.7B', response_format: 'json', prompt };
  const chunks = Object.entries(fields).map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${path.basename(item.audio_file)}"\r\nContent-Type: audio/wav\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { ...item, body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
});
// Health monitoring has its own pool and cannot wait behind audio uploads.
const agent = new http.Agent({ keepAlive: true, maxSockets: 60, maxFreeSockets: 60 });
const healthAgent = new http.Agent({ keepAlive: true, maxSockets: 2, maxFreeSockets: 2 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const elapsed = started => Math.round((performance.now() - started) * 10) / 10;

function call(route, user, fixture, monitoring = false) {
  return new Promise(resolve => {
    const started = performance.now();
    const timing = {};
    let deadline;
    const finish = result => {
      clearTimeout(deadline);
      resolve({ ...result, http_ms: elapsed(started), ...timing });
    };
    const headers = user ? { Authorization: `Bearer ${user.api_key}` } : {};
    if (fixture) Object.assign(headers, { 'Content-Type': fixture.contentType, 'Content-Length': fixture.body.length });
    const request = http.request(new URL(route, endpoint), { agent: monitoring ? healthAgent : agent, method: fixture ? 'POST' : 'GET', headers }, response => {
      timing.first_byte_ms = elapsed(started);
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', error => finish({ status: 0, error_code: error.code || error.name }));
      response.on('end', () => {
        try { finish({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { finish({ status: response.statusCode, error_code: 'invalid_json_response' }); }
      });
    });
    request.once('socket', socket => {
      timing.socket_wait_ms = elapsed(started);
      if (socket.connecting) socket.once('connect', () => { timing.connected_ms = elapsed(started); });
      else timing.connected_ms = elapsed(started);
    });
    request.once('finish', () => { timing.request_finished_ms = elapsed(started); });
    request.on('error', error => finish({ status: 0, error_code: error.code || error.name }));
    deadline = setTimeout(() => request.destroy(Object.assign(new Error('Request deadline'), { code: 'CLIENT_DEADLINE' })), fixture ? 60000 : 5000);
    request.end(fixture?.body);
  });
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99, 100].map(p => [`p${p}`, sorted.length ? sorted[Math.ceil(sorted.length * p / 100) - 1] : null]));
}
const counts = values => values.reduce((result, value) => { result[String(value)] = (result[String(value)] || 0) + 1; return result; }, {});
const report = { started_at: new Date().toISOString(), origin: endpoint.origin, mode: '50_users_one_synchronized_burst',
  offered_requests: 50, distinct_users: 50, distinct_questions: 50, seconds_per_audio: 30,
  total_audio_seconds: 1500, retry_count: 0, request_hotwords_enabled: true,
  voice: manifest.voice, synthetic_speech: true, inference_configuration_changed: false,
  audio_request_deadline_ms: 60000, speech_warmup_requests: 0, health_samples: [], samples: [] };

(async () => {
  let timer;
  const healthPending = new Set();
  try {
    const before = await call('/health', null, null, true);
    if (before.status !== 200 || before.body?.status !== 'ready' || before.body.scheduler.queued || before.body.scheduler.running) throw new Error('Service is not ready and idle');
    report.health_before = before.body;
    const preflight = await Promise.all(users.map(user => call('/v1/asr/status', user)));
    report.preflight_statuses = counts(preflight.map(result => result.status));
    if (preflight.some(result => result.status !== 200)) throw new Error('Temporary user authentication preflight failed');
    report.status_before = preflight[0].body;
    await sleep(2000);
    timer = setInterval(() => {
      const task = call('/health', null, null, true).then(result => {
        report.health_samples.push({ at: new Date().toISOString(), status: result.status, http_ms: result.http_ms, scheduler: result.body?.scheduler });
      }).finally(() => healthPending.delete(task));
      healthPending.add(task);
    }, 200);
    report.burst_started_at = new Date().toISOString();
    const base = performance.now();
    report.samples = await Promise.all(users.map(async (user, index) => {
      const fixture = fixtures[index];
      const dispatch = elapsed(base);
      const result = await call('/v1/audio/transcriptions', user, fixture);
      const body = result.body || {};
      const text = typeof body.text === 'string' ? body.text : '';
      return { user_id: user.user_id, question_id: fixture.id, title: fixture.title, audio_file: fixture.audio_file,
        reference_text: fixture.reference_text, hotwords: fixture.hotwords, audio_sha256: fixture.sha256,
        dispatch_ms: dispatch, status: result.status, http_ms: result.http_ms,
        socket_wait_ms: result.socket_wait_ms, request_finished_ms: result.request_finished_ms, first_byte_ms: result.first_byte_ms,
        error_code: body.detail?.code || result.error_code || (result.status === 200 ? null : 'http_error'),
        error_message: body.detail?.message, request_id: body.request_id,
        server_elapsed_ms: body.elapsed_ms, queue_ms: body.queue_ms, inference_ms: body.inference_ms, batch_size: body.batch_size,
        nonempty_text: result.status === 200 && text.trim().length > 0,
        missing_terms: result.status === 200 ? fixture.hotwords.filter(term => !text.toLowerCase().includes(term.toLowerCase())) : undefined,
        text: result.status === 200 ? text : undefined };
    }));
    report.burst_finished_at = new Date().toISOString();
    report.burst_seconds = elapsed(base) / 1000;
    const successful = report.samples.filter(sample => sample.status === 200);
    report.summary = {
      http_successes: successful.length, nonempty_transcriptions: successful.filter(sample => sample.nonempty_text).length,
      http_success_rate: successful.length / 50, nonempty_transcription_rate: successful.filter(sample => sample.nonempty_text).length / 50,
      http_statuses: counts(report.samples.map(sample => sample.status)),
      errors: counts(report.samples.filter(sample => sample.status !== 200).map(sample => sample.error_code)),
      successful_http_ms: distribution(successful.map(sample => sample.http_ms)),
      failed_http_ms: distribution(report.samples.filter(sample => sample.status !== 200).map(sample => sample.http_ms)),
      successful_queue_ms: distribution(successful.map(sample => sample.queue_ms)),
      successful_inference_ms: distribution(successful.map(sample => sample.inference_ms)),
      dispatch_ms: distribution(report.samples.map(sample => sample.dispatch_ms)),
      socket_wait_ms: distribution(report.samples.map(sample => sample.socket_wait_ms)),
      request_finished_ms: distribution(report.samples.map(sample => sample.request_finished_ms)),
      batch_sizes: counts(successful.map(sample => sample.batch_size)),
      nonempty_within_2000ms: successful.filter(sample => sample.nonempty_text && sample.http_ms <= 2000).length,
    };
    await sleep(2000);
    clearInterval(timer);
    timer = undefined;
    await Promise.all(healthPending);
    report.health_after = (await call('/health', null, null, true)).body;
    report.status_after = (await call('/v1/asr/status', users[0])).body;
    report.finished_at = new Date().toISOString();
    fs.writeFileSync(args.output, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ ...report.summary, burst_started_at: report.burst_started_at,
      burst_finished_at: report.burst_finished_at, burst_seconds: report.burst_seconds,
      health_after: report.health_after, output: args.output }));
    if (report.health_after?.scheduler?.queued || report.health_after?.scheduler?.running) process.exitCode = 2;
  } finally {
    clearInterval(timer);
    agent.destroy();
    healthAgent.destroy();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
