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
