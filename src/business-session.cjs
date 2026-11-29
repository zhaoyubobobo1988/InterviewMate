const fs = require('node:fs/promises');
const { hostname } = require('node:os');
const { randomBytes, randomUUID } = require('node:crypto');
const path = require('node:path');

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

async function request(fetchService, baseUrl, route, { method = 'GET', token, body } = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('校内账号请使用 HTTPS 服务地址。隔离联调支持本机隧道。');
  }
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetchService(baseUrl + route, {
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

async function accountIdentity(fetchService, { baseUrl, token }) {
  const profile = await request(fetchService, baseUrl, '/account/me', { token });
  const { user_id, created_at } = profile;
  if (typeof user_id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(user_id) ||
      typeof created_at !== 'string' || !Number.isFinite(Date.parse(created_at))) {
    throw new Error('校内服务未返回完整账号标识');
  }
  return { userId: user_id.toLowerCase(), createdAt: created_at };
}

class BusinessSession {
  constructor(deviceFile, onChange, safeStorage, fetchService = fetch) {
    this.deviceFile = deviceFile;
    this.sessionFile = path.join(path.dirname(deviceFile), 'campus-session');
    this.onChange = onChange;
    this.safeStorage = safeStorage;
    this.fetchService = fetchService;
    this.balanceRequest = 0;
  }

  get signedIn() { return Boolean(this.account); }

  state() {
    return {
      username: this.account?.username ?? null,
      balance: this.balance ?? null,
      balanceRefreshFailed: Boolean(this.balanceRefreshFailed),
      interview: this.interview ?? null,
      endPending: Boolean(this.endPending),
      settlement: this.settlement ?? null,
      notice: this.notice ?? '',
    };
  }

  publish() { this.onChange(this.state()); }

  async restore(baseUrl) {
    if (this.account) return this.state();
    let encrypted;
    try { encrypted = await fs.readFile(this.sessionFile); }
    catch (error) { if (error.code === 'ENOENT') return this.state(); throw error; }

    let account, shouldReEncrypt;
    try {
      const decrypted = await this.safeStorage.decryptStringAsync(encrypted);
      account = JSON.parse(decrypted.result);
      shouldReEncrypt = decrypted.shouldReEncrypt;
      if (typeof account.baseUrl !== 'string' || typeof account.username !== 'string' ||
          typeof account.token !== 'string' || !account.token.startsWith('ims_')) throw new Error('登录状态格式无效');
    } catch (cause) {
      throw Object.assign(new Error('本机保存的登录状态无法读取，请重新登录', { cause }), { code: 'saved_session_unreadable' });
    }
    if (account.baseUrl !== baseUrl) return this.state();
    try {
      const [identity, balance] = await Promise.all([
        accountIdentity(this.fetchService, account),
        request(this.fetchService, baseUrl, '/account/balance', { token: account.token }),
      ]);
      Object.assign(account, identity);
      this.balance = balance;
    }
    catch (error) {
      if (error.code === 'invalid_session') await fs.rm(this.sessionFile, { force: true });
      throw error;
    }
    this.account = account;
    if (shouldReEncrypt) await this.rememberAccount();
    this.publish();
    return this.state();
  }

  async register(baseUrl, credentials) {
    const username = typeof credentials?.username === 'string' ? credentials.username.trim() : '';
    const password = credentials?.password;
    if (!username || [...username].length > 8) throw new Error('用户名请填写 1–8 个字');
    if (typeof password !== 'string' || !password || [...password].length > 16) throw new Error('密码请填写 1–16 个字符');
    await request(this.fetchService, baseUrl, '/account/register', { method: 'POST', body: { username, password } });
    return this.login(baseUrl, { username, password });
  }

  async login(baseUrl, { username, password }) {
    if (this.account) throw new Error('请先退出当前账号');
    const result = await request(this.fetchService, baseUrl, '/account/login', {
      method: 'POST',
      body: { username, password, device_credential: await deviceCredential(this.deviceFile), device_name: hostname().slice(0, 128) },
    });
    if (typeof result.token !== 'string' || !result.token.startsWith('ims_')) throw new Error('业务服务未返回有效登录令牌');
    const account = { baseUrl, username: username.trim(), token: result.token };
    this.account = { ...account, ...await accountIdentity(this.fetchService, account) };
    await this.rememberAccount();
    this.publish();
    return this.refreshBalance();
  }

  async rememberAccount() {
    const staged = `${this.sessionFile}.${randomUUID()}.tmp`;
    try {
      const { baseUrl, username, token } = this.account;
      const encrypted = await this.safeStorage.encryptStringAsync(JSON.stringify({ baseUrl, username, token }));
      await fs.writeFile(staged, encrypted, { mode: 0o600 });
      await fs.rename(staged, this.sessionFile);
    } catch {
      this.notice = '无法保存登录状态，下次启动需要重新登录';
    } finally {
      await fs.rm(staged, { force: true });
    }
  }

  async call(route, options = {}) {
    if (!this.account) throw new Error('请先登录校内账号');
    const account = this.account;
    try { return await request(this.fetchService, account.baseUrl, route, { ...options, token: account.token }); }
    catch (error) {
      if (error.code === 'invalid_session' && this.account === account) await this.clear();
      throw error;
    }
  }

  async refreshBalance() {
    const account = this.account;
    const requestId = ++this.balanceRequest;
    let balance, failure;
    try { balance = await this.call('/account/balance'); }
    catch (error) { failure = error; }
    // 较早发出的查询即使最后返回，也不能覆盖结算后的余额。
    if (this.account === account && requestId === this.balanceRequest) {
      this.balanceRefreshFailed = Boolean(failure);
      if (!failure) this.balance = balance;
      this.publish();
    }
    if (failure) throw failure;
    return this.state();
  }

  async ledger(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效的额度记录页码');
    this.requireOnlineAccess();
    return this.call('/account/ledger?offset=' + offset);
  }

  async logout() {
    if (this.interview) throw new Error('请先结束本场面试');
    await this.call('/account/logout', { method: 'POST' });
    await this.clear();
    return this.state();
  }

  async clear() {
    clearTimeout(this.timer);
    this.account = this.balance = this.interview = this.settlement = this.startId = this.notice = this.endPending = undefined;
    this.balanceRefreshFailed = false;
    try { await fs.rm(this.sessionFile, { force: true }); }
    finally { this.publish(); }
  }

  assertSameEndpoint(baseUrl) {
    if (this.account && this.account.baseUrl !== baseUrl) throw new Error('请先退出当前账号，再更换服务地址');
  }

  requireOnlineAccess() {
    if (this.balanceRefreshFailed) throw new Error('暂时无法验证在线授权，请检查校内网络或 VPN');
  }

  provider(service, requireInterview = false) {
    if (!this.account) return service;
    this.assertSameEndpoint(service.baseUrl);
    this.requireOnlineAccess();
    if (requireInterview && !this.interview) throw new Error('请先开始面试');
    if (requireInterview && this.endPending) throw new Error('正在确认本场结算');
    return { ...service, apiKey: this.account.token, interviewId: this.interview?.interview_session_id };
  }

  async start() {
    if (this.interview) return this.state();
    this.requireOnlineAccess();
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
    if (this.endPending) {
      try { await this.end(); } catch { /* end 已更新重连状态并安排下次确认。 */ }
      return;
    }
    const id = interview.interview_session_id;
    try {
      const view = await this.call('/interviews/' + id + '/heartbeat', {
        method: 'POST', body: { sequence: interview.last_heartbeat_seq + 1 },
      });
      if (this.interview?.interview_session_id !== id || this.endPending) return;
      if (view.ended_at) await this.settle(view);
      else {
        this.interview = view;
        this.notice = undefined;
        this.publish();
      }
    } catch (error) {
      if (this.interview?.interview_session_id !== id || this.endPending) return;
      this.notice = '暂时无法确认在线，正在重连';
      this.publish();
    } finally {
      if (this.interview?.interview_session_id === id && !this.endPending) this.scheduleHeartbeat();
    }
  }

  async end() {
    if (!this.interview) return this.state();
    if (this.ending) return this.state();
    const id = this.interview.interview_session_id;
    clearTimeout(this.timer);
    this.ending = this.endPending = true;
    this.notice = '正在确认结算';
    this.publish();
    try {
      return await this.settle(await this.call('/interviews/' + id + '/end', { method: 'POST' }));
    } catch (error) {
      if (this.interview?.interview_session_id === id) {
        this.notice = '结算待确认，正在重连';
        this.publish();
        this.scheduleHeartbeat();
      }
      throw error;
    } finally { this.ending = false; }
  }

  async settle(view) {
    clearTimeout(this.timer);
    this.interview = this.notice = this.endPending = undefined;
    this.settlement = view;
    this.balance = undefined;
    this.balanceRefreshFailed = false;
    this.publish();
    try { return await this.refreshBalance(); }
    catch { return this.state(); } // 扣时回执已确认，界面保留结算并提示余额刷新失败。
  }
}

module.exports = { BusinessSession };
