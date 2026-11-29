const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { BusinessSession } = require('../src/business-session.cjs');

test('校内会话重启后重新验证，连接失败保留，明确失效或退出时清除', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-session-'));
  const file = path.join(directory, 'campus-session');
  const device = path.join(directory, 'device-credential');
  t.after(async () => {
    await Promise.all([fs.rm(file, { force: true }), fs.rm(device, { force: true })]);
    await fs.rmdir(directory);
  });
  const token = 'ims_test-session';
  const userId = '00000000-0000-4000-8000-000000000003';
  const createdAt = '2026-01-01T00:00:00Z';
  const code = value => Buffer.from(value).map(byte => byte ^ 0xaf);
  const storage = {
    async encryptStringAsync(value) { return code(value); },
    async decryptStringAsync(value) { return { result: code(value).toString('utf8'), shouldReEncrypt: false }; },
  };
  const session = () => new BusinessSession(device, () => {}, storage);

  let balanceStatus = 200;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'POST' && request.url === '/v1/account/login') {
      request.resume();
      response.end(JSON.stringify({ token }));
    } else if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end('{"detail":{"code":"invalid_session"}}');
    } else if (request.url === '/v1/account/me') {
      response.end(JSON.stringify({ user_id: userId, created_at: createdAt }));
    } else if (request.url === '/v1/account/balance') {
      const balance = { gift_seconds: 60, paid_seconds: 0 };
      const failure = { detail: { code: balanceStatus === 401 ? 'invalid_session' : 'temporarily_unavailable' } };
      response.writeHead(balanceStatus).end(JSON.stringify(balanceStatus === 200 ? balance : failure));
    } else if (request.url === '/v1/account/logout') {
      response.writeHead(204).end();
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
  const credentials = { username: '旧账号名称仍然可以登录', password: 'long-legacy-password' };

  await session().login(endpoint, credentials);
  const encrypted = await fs.readFile(file);
  assert.equal(encrypted.includes(token), false);
  assert.equal(encrypted.includes(credentials.password), false);
  assert.deepEqual(JSON.parse((await storage.decryptStringAsync(encrypted)).result), { baseUrl: endpoint, username: credentials.username, token });
  assert.equal((await session().restore(endpoint + '/other')).username, null);

  balanceStatus = 503;
  await assert.rejects(session().restore(endpoint), { code: 'temporarily_unavailable' });
  assert.deepEqual(await fs.readFile(file), encrypted);

  balanceStatus = 401;
  await assert.rejects(session().restore(endpoint), { code: 'invalid_session' });
  await assert.rejects(fs.access(file), { code: 'ENOENT' });

  balanceStatus = 200;
  await session().login(endpoint, credentials);
  const restored = session();
  assert.equal((await restored.restore(endpoint)).balance.gift_seconds, 60);
  assert.equal(restored.account.userId, userId);
  assert.equal(restored.account.createdAt, createdAt);
  balanceStatus = 503;
  await assert.rejects(restored.refreshBalance(), { code: 'temporarily_unavailable' });
  assert.equal(restored.state().username, credentials.username);
  assert.equal(restored.state().balanceRefreshFailed, true);
  await assert.rejects(restored.start(), /暂时无法验证在线授权/);
  await assert.rejects(restored.ledger(0), /暂时无法验证在线授权/);
  assert.throws(() => restored.provider({ baseUrl: endpoint }), /暂时无法验证在线授权/);
  balanceStatus = 200;
  assert.equal((await restored.refreshBalance()).balanceRefreshFailed, false);
  assert.equal(restored.provider({ baseUrl: endpoint }).apiKey, token);
  await restored.logout();
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
});

test('结束请求失败时保留待确认场次，恢复后确认同一笔结算', async t => {
  let ends = 0;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/interviews/current/end') {
      ends++;
      if (ends === 1) return response.writeHead(503).end('{}');
      return response.end(JSON.stringify({ interview_session_id: 'current', ended_at: 'done', charged_seconds: 2 }));
    }
    assert.equal(request.url, '/v1/account/balance');
    response.end(JSON.stringify({ gift_seconds: 58, paid_seconds: 0 }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  const session = new BusinessSession('device-test', () => {});
  t.after(() => clearTimeout(session.timer));
  session.account = { baseUrl, username: 'student', token: 'ims_test' };
  session.interview = { interview_session_id: 'current', last_heartbeat_seq: 0 };
  await assert.rejects(session.end(), /503/);
  assert.equal(session.state().endPending, true);
  assert.match(session.state().notice, /正在重连/);
  assert.equal((await session.start()).interview.interview_session_id, 'current');
  assert.throws(() => session.provider({ baseUrl }, true), /确认本场结算/);
  await session.heartbeat();
  const state = session.state();
  assert.equal(state.interview, null);
  assert.equal(state.endPending, false);
  assert.equal(state.settlement.charged_seconds, 2);
  assert.equal(state.balance.gift_seconds, 58);
  assert.equal(ends, 2);
});

test('结算已确认时保留回执，余额恢复后忽略结算前发出的旧查询', async () => {
  const baseUrl = 'http://127.0.0.1:18186/v1';
  const settlement = { interview_session_id: 'current', ended_at: 'done', charged_seconds: 2 };
  const fresh = { gift_seconds: 58, paid_seconds: 0 };
  let releaseOld, balanceReads = 0;
  const oldResponse = new Promise(resolve => { releaseOld = resolve; });
  const session = new BusinessSession('device-test', () => {}, null, async url => {
    if (url.endsWith('/end')) return Response.json(settlement);
    assert.equal(url, baseUrl + '/account/balance');
    balanceReads++;
    if (balanceReads === 1) return oldResponse;
    if (balanceReads === 2) return Response.json({}, { status: 503 });
    return Response.json(fresh);
  });
  session.account = { baseUrl, username: 'student', token: 'ims_test' };
  session.interview = { interview_session_id: 'current' };
  session.balance = { gift_seconds: 60, paid_seconds: 0 };

  const pending = session.refreshBalance();
  const ended = await session.end();
  assert.deepEqual(ended.settlement, settlement);
  assert.equal(ended.interview, null);
  assert.equal(ended.endPending, false);
  assert.equal(ended.balance, null);
  assert.equal(ended.balanceRefreshFailed, true);

  const recovered = await session.refreshBalance();
  assert.deepEqual(recovered.balance, fresh);
  assert.equal(recovered.balanceRefreshFailed, false);
  releaseOld(Response.json({ gift_seconds: 60, paid_seconds: 0 }));
  assert.deepEqual((await pending).balance, fresh);
});
