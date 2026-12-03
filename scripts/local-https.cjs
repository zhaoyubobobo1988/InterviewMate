const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { buffer, json } = require('node:stream/consumers');
const { setTimeout: delay } = require('node:timers/promises');
const { DEFAULT_CONFIG } = require('../src/core.cjs');
const { createCampusConnection } = require('../src/campus-connection.cjs');

const root = path.resolve(__dirname, '..');
const loopback = '127.0.0.1';
const demoUser = { username: '演示', password: 'demo-pass' };
const model = DEFAULT_CONFIG.asr.model;

function issueDemoCertificate(directory) {
  const gitOpenSSL = 'C:/Program Files/Git/usr/bin/openssl.exe';
  const executable = process.platform === 'win32' && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl';
  const openssl = (...args) => execFileSync(executable, args, { cwd: directory, stdio: 'pipe', timeout: 10000 });
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=InterviewMate Demo CA',
    '-keyout', 'ca.key', '-out', 'ca.pem', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=InterviewMate Demo Server',
    '-keyout', 'server.key', '-out', 'server.csr', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-addext', 'extendedKeyUsage=serverAuth');
  openssl('x509', '-req', '-days', '1', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key',
    '-CAcreateserial', '-copy_extensions', 'copy', '-out', 'server.pem');
}

function withJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
}

function createMockCampus() {
  const entry = (kind, seconds) => ({ entry_kind: kind, gift_delta_seconds: seconds, paid_delta_seconds: 0, created_at: new Date().toISOString() });
  const newAccount = (password, gift) => ({
    user_id: randomUUID(), created_at: new Date().toISOString(), password, gift, ledger: gift ? [entry('gift', gift)] : [],
  });
  const accounts = new Map([[demoUser.username, newAccount(demoUser.password, 300)]]);
  const sessions = new Map();

  async function handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    const route = url.pathname;
    const post = request.method === 'POST';
    const send = (status, value) => withJson(response, status, value);
    const fail = (status, code) => send(status, { detail: { code } });
    if (route === '/health') return send(200, { status: 'ready', model });
    if (post && route === '/v1/account/register') {
      const { username, password } = await json(request);
      if (accounts.has(username)) return fail(409, 'username_taken');
      accounts.set(username, newAccount(password, 0));
      return send(201, { username });
    }
    if (post && route === '/v1/account/login') {
      const { username, password } = await json(request);
      const account = accounts.get(username);
      if (!account || account.password !== password) return fail(401, 'invalid_credentials');
      const token = 'ims_demo_' + randomUUID();
      sessions.set('Bearer ' + token, { account, username });
      return send(200, { token });
    }
    const auth = request.headers.authorization;
    const session = sessions.get(auth);
    if (!session) return fail(401, 'invalid_session');
    const { account } = session;
    if (route === '/v1/account/me') return send(200, {
      username: session.username, user_id: account.user_id, created_at: account.created_at,
    });
    if (route === '/v1/account/balance') return send(200, { gift_seconds: account.gift, paid_seconds: 0 });
    if (route === '/v1/answers/health') return send(200, { ready: true });
    if (route === '/v1/account/ledger') {
      const offset = Number(url.searchParams.get('offset'));
      return send(200, { entries: account.ledger.slice(offset, offset + 50) });
    }
    if (post && route === '/v1/account/logout') {
      sessions.delete(auth);
      return response.writeHead(204).end();
    }
    if (post && route === '/v1/interviews/start') {
      await json(request);
      if (!account.gift) return fail(409, 'balance_exhausted');
      session.interview ??= { interview_session_id: randomUUID(), last_heartbeat_seq: 0, reserved_seconds: account.gift, started_at: new Date().toISOString() };
      return send(200, session.interview);
    }
    const interview = session.interview;
    if (interview && post) {
      const prefix = '/v1/interviews/' + interview.interview_session_id;
      if (route === prefix + '/heartbeat') {
        interview.last_heartbeat_seq = (await json(request)).sequence;
        return send(200, interview);
      }
      if (route === prefix + '/end') {
        const charged = Math.min(2, account.gift);
        account.gift -= charged;
        account.ledger.unshift(entry('usage', -charged));
        delete session.interview;
        return send(200, { ...interview, ended_at: new Date().toISOString(), charged_seconds: charged });
      }
    }
    if (post && ['/v1/audio/transcriptions', '/v1/answers/stream'].includes(route)) {
      if (!interview || request.headers['x-interview-session-id'] !== interview.interview_session_id) {
        return fail(409, 'interview_session_required');
      }
      if (route === '/v1/audio/transcriptions') {
        const form = await new Response(await buffer(request), {
          headers: { 'content-type': request.headers['content-type'] },
        }).formData();
        const wav = Buffer.from(await form.get('file').arrayBuffer());
        assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
        return send(200, { request_id: randomUUID(), question_id: form.get('question_id'), text: '请介绍一下你最近完成的一个项目。' });
      }
      const { question_id: questionId } = await json(request);
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const event = (type, fields = {}) => 'data: ' + JSON.stringify({ type, question_id: questionId, ...fields }) + '\n\n';
      response.write(event('delta', { delta: '**先交代项目目标。**' }));
      await delay(180);
      response.write(event('delta', { delta: '\n\n- 说明自己负责的部分。\n- 用实测结果收尾。' }));
      return response.end(event('done'));
    }
    return fail(404, 'demo_route_not_found');
  }

  return http.createServer((request, response) => {
    handle(request, response).catch(error => response.destroy(error));
  });
}

function createGateway(certificate, port) {
  return https.createServer(certificate, (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname !== '/health' && !pathname.startsWith('/v1/')) return response.writeHead(404).end();
    const upstream = http.request({
      hostname: loopback, port, method: request.method, path: request.url,
      headers: { ...request.headers, 'x-forwarded-proto': 'https' },
    }, reply => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
    });
    upstream.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    request.pipe(upstream);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, () => resolve(server.address().port));
  });
}

function close(server) {
  if (!server?.listening) return;
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

async function removeDemoDirectory(parent, directory) {
  const resolved = await fs.realpath(directory);
  assert.equal(path.dirname(resolved), parent);
  assert(path.basename(resolved).startsWith('https-demo-'));
  await fs.rm(resolved, { recursive: true });
}

async function startLocalHttpsDemo(dataDirectory) {
  const parent = await fs.realpath(dataDirectory);
  const directory = await fs.mkdtemp(path.join(parent, 'https-demo-'));
  let backend, gateway;
  const dispose = async () => {
    await close(gateway);
    await close(backend);
    await removeDemoDirectory(parent, directory);
  };
  try {
    issueDemoCertificate(directory);
    backend = createMockCampus();
    const backendPort = await listen(backend);
    gateway = createGateway({
      key: await fs.readFile(path.join(directory, 'server.key')),
      cert: await fs.readFile(path.join(directory, 'server.pem')),
    }, backendPort);
    const baseUrl = 'https://' + loopback + ':' + await listen(gateway) + '/v1';
    const caCertificate = await fs.readFile(path.join(directory, 'ca.pem'), 'utf8');
    return { profile: { baseUrl, caCertificate }, close: dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function verifyCertificate(profile) {
  const { baseUrl } = profile;
  const connection = createCampusConnection(profile);
  const url = baseUrl + '/account/me';
  await assert.rejects(fetch(url), error => ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.cause?.code));
  const anonymous = await connection.fetch(url);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).detail.code, 'invalid_session');

  const wrongBaseUrl = baseUrl.replace(loopback, 'localhost');
  const wrongConnection = createCampusConnection({ ...profile, baseUrl: wrongBaseUrl });
  await assert.rejects(wrongConnection.fetch(wrongBaseUrl + '/account/me'), /校内服务证书校验失败/);
  await assert.rejects(connection.fetch(wrongBaseUrl + '/account/me'), /fetch failed/);
  console.log('PASS: 正确证书通过，无令牌返回 401；不受信任、地址不匹配和其他来源均被拒绝。');
}

async function main() {
  const check = process.argv.includes('--check');
  const data = path.join(root, 'local-data');
  await fs.mkdir(data, { recursive: true });
  const demoRoot = await fs.realpath(data);
  const directory = await fs.mkdtemp(path.join(demoRoot, 'https-demo-'));
  try {
    if (check) {
      const demo = await startLocalHttpsDemo(directory);
      try { await verifyCertificate(demo.profile); }
      finally { await demo.close(); }
    }

    const demoApp = path.join(directory, 'app');
    await fs.cp(path.join(root, 'src'), path.join(demoApp, 'src'), { recursive: true });
    await fs.mkdir(path.join(demoApp, 'scripts'));
    await fs.copyFile(__filename, path.join(demoApp, 'scripts', path.basename(__filename)));
    await fs.writeFile(path.join(demoApp, 'package.json'), JSON.stringify({
      name: 'interviewmate-https-demo',
      main: check ? 'local-https-electron.cjs' : 'src/main.cjs',
    }));
    const localData = path.join(demoApp, 'local-data');
    await fs.mkdir(localData);
    await fs.writeFile(path.join(localData, 'https-demo.enabled'), '');
    if (check) {
      await fs.copyFile(path.join(__dirname, 'fixtures', 'local-https-electron.cjs'), path.join(demoApp, 'local-https-electron.cjs'));
      const oldConfig = structuredClone(DEFAULT_CONFIG);
      oldConfig.asr.baseUrl = 'https://127.0.0.1:1/v1';
      oldConfig.asr.apiKey = 'obsolete-demo-key';
      oldConfig.practice.autoAsk = false;
      const demoData = path.join(localData, 'https-demo-data');
      await fs.mkdir(demoData);
      await fs.writeFile(path.join(demoData, 'config.local.json'), JSON.stringify(oldConfig));
    } else {
      console.log('测试账号 ' + demoUser.username + '，密码 ' + demoUser.password);
    }

    const child = spawn(require('electron'), [demoApp, ...(check ? ['--https-demo-check'] : [])], {
      cwd: demoApp, windowsHide: check, stdio: 'inherit',
      signal: check ? AbortSignal.timeout(45000) : undefined,
    });
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(exit, 0, 'Windows 本机 HTTPS 联调退出异常');
  } finally {
    await removeDemoDirectory(demoRoot, directory);
  }
}

module.exports = { startLocalHttpsDemo };

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
