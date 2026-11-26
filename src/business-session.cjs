const fs = require('node:fs/promises');
const { hostname } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');

const messages = {
  invalid_credentials: '用户名或密码错误',
  invalid_session: '登录已失效，请重新登录',
  invalid_registration: '用户名或密码不符合要求',
  username_taken: '这个用户名已被注册',
  balance_exhausted: '余额不足，请联系管理员赠送时长',
  interview_in_progress: '此账号已有进行中的面试',
  interview_session_required: '请先开始面试',
  device_limit_reached: '设备已达绑定上限',
};

async function request(baseUrl, route, { method = 'GET', token, body } = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('校内账号请使用 HTTPS 服务地址。隔离联调支持本机隧道。');
  }
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(baseUrl + route, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (response.status === 204) return;
  const detail = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = detail?.detail;
    const error = new Error(failure?.messages?.join('；') || messages[failure?.code] || ('业务服务返回 HTTP ' + response.status));
    error.code = failure?.code;
    throw error;
  }
  if (!detail) throw new Error('业务服务未返回 JSON');
  return detail;
}

async function deviceCredential(file) {
  try { return (await fs.readFile(file, 'utf8')).trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = randomBytes(32).toString('base64url');
  try { await fs.writeFile(file, value, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return (await fs.readFile(file, 'utf8')).trim();
  }
  return value;
}

class BusinessSession {
  constructor(deviceFile, onChange) {
    this.deviceFile = deviceFile;
    this.onChange = onChange;
  }

  state() {
    return {
      username: this.account?.username ?? null,
      balance: this.balance ?? null,
      interview: this.interview ?? null,
      settlement: this.settlement ?? null,
      notice: this.notice ?? '',
    };
  }

  publish() { this.onChange(this.state()); }

  async register(baseUrl, credentials) {
    const { username, password } = credentials;
    await request(baseUrl, '/account/register', { method: 'POST', body: { username, password } });
    return this.login(baseUrl, credentials);
  }

  async login(baseUrl, { username, password }) {
    if (this.account) throw new Error('请先退出当前账号');
    const result = await request(baseUrl, '/account/login', {
      method: 'POST',
      body: { username, password, device_credential: await deviceCredential(this.deviceFile), device_name: hostname().slice(0, 128) },
    });
    if (typeof result.token !== 'string' || !result.token.startsWith('ims_')) throw new Error('业务服务未返回有效登录令牌');
    this.account = { baseUrl, username: username.trim(), token: result.token };
    this.publish();
    return this.refreshBalance();
  }

  call(route, options = {}) {
    if (!this.account) throw new Error('请先登录校内账号');
    const account = this.account;
    return request(account.baseUrl, route, { ...options, token: account.token }).catch(error => {
      if (error.code === 'invalid_session' && this.account === account) this.clear();
      throw error;
    });
  }

  async refreshBalance() {
    const account = this.account;
    const balance = await this.call('/account/balance');
    if (this.account === account) {
      this.balance = balance;
      this.publish();
    }
    return this.state();
  }

  async logout() {
    if (this.interview) throw new Error('请先结束本场面试');
    await this.call('/account/logout', { method: 'POST' });
    this.clear();
    return this.state();
  }

  clear() {
    clearTimeout(this.timer);
    this.account = this.balance = this.interview = this.settlement = this.startId = this.notice = undefined;
    this.publish();
  }

  assertSameEndpoint(baseUrl) {
    if (this.account && this.account.baseUrl !== baseUrl) throw new Error('请先退出当前账号，再更换服务地址');
  }

  provider(service, requireInterview = false) {
    if (!this.account) return service;
    this.assertSameEndpoint(service.baseUrl);
    if (requireInterview && !this.interview) throw new Error('请先开始面试');
    return { ...service, apiKey: this.account.token, interviewId: this.interview?.interview_session_id };
  }

  async start() {
    if (this.interview) return this.state();
    this.startId ??= randomUUID();
    const view = await this.call('/interviews/start', {
      method: 'POST', body: { start_request_id: this.startId },
    });
    this.startId = undefined;
    this.settlement = this.notice = undefined;
    this.interview = view;
    if (view.ended_at) return this.settle(view);
    this.scheduleHeartbeat();
    this.publish();
    return this.state();
  }

  scheduleHeartbeat() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.heartbeat(), 10000);
    this.timer.unref();
  }

  async heartbeat() {
    const interview = this.interview;
    if (!interview) return;
    const id = interview.interview_session_id;
    try {
      const view = await this.call('/interviews/' + id + '/heartbeat', {
        method: 'POST', body: { sequence: interview.last_heartbeat_seq + 1 },
      });
      if (this.interview?.interview_session_id !== id) return;
      if (view.ended_at) await this.settle(view);
      else {
        this.interview = view;
        this.notice = undefined;
        this.publish();
      }
    } catch (error) {
      if (this.interview?.interview_session_id !== id) return;
      this.notice = '暂时无法确认在线，正在重连';
      this.publish();
    } finally {
      if (this.interview?.interview_session_id === id) this.scheduleHeartbeat();
    }
  }

  async end() {
    if (!this.interview) return this.state();
    const id = this.interview.interview_session_id;
    return this.settle(await this.call('/interviews/' + id + '/end', { method: 'POST' }));
  }

  async settle(view) {
    clearTimeout(this.timer);
    this.interview = this.notice = undefined;
    this.settlement = view;
    this.balance = undefined;
    this.publish();
    return this.refreshBalance();
  }
}

module.exports = { BusinessSession };
