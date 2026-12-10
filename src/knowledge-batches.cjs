const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const https = require('node:https');
const http = require('node:http');
const { headers } = require('./core.cjs');

const reasons = {
  document_quota_reached: '已达到文档数量上限', document_storage_quota_reached: '已达到个人知识库容量上限',
  document_processing: '该文档正在处理', batch_in_progress: '请等待本次更新完成',
  document_name_conflict: '文件名与其他资料冲突', rag_document_queue_full: '处理队列已满，请稍后重试',
  rag_unavailable: '个人知识库暂不可用', interview_in_progress: '面试期间草稿已冻结，可查看文档状态和切换知识库',
  knowledge_not_ready: '知识库尚未就绪', retry_limit_reached: '已达到本次变更的重试上限',
  invalid_document_size: '文件为空或超过单文件限制', invalid_document_type: '不支持此文件格式',
  staged_file_not_found: '暂存文件已过期或不可用，请撤回后重新添加', daily_batch_limit_reached: '今日提交次数已用完',
};

async function decode(response) {
  if (response.status === 204) return null;
  if (response.ok) return response.json();
  const value = await response.json().catch(() => ({}));
  const detail = value.detail ?? value;
  const error = new Error(reasons[detail.code] || detail.message || detail.messages?.join('，') || ('知识库请求失败 HTTP ' + response.status));
  error.status = response.status;
  error.definitive = Boolean(detail.code) && [400, 403, 404, 409, 410, 413, 422, 429].includes(response.status);
  throw error;
}

// Count bytes handed to the socket, excluding MIME framing. Only the server can acknowledge 100%.
async function upload(provider, ca, file, filename, draftId, progress) {
  const body = new FormData();
  body.set('draft_id', draftId);
  body.set('file', new Blob([file]), filename);
  const url = new URL(provider.baseUrl + '/knowledge/staged-files');
  const message = new Request(url, { method: 'POST', body });
  const bytes = Buffer.from(await message.arrayBuffer());
  const offset = bytes.indexOf('\r\n\r\n', bytes.indexOf('name="file"')) + 4;
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      ca, method: 'POST', signal: AbortSignal.timeout(45000),
      headers: { ...headers(provider), 'Content-Type': message.headers.get('content-type'), 'Content-Length': bytes.length },
    }, res => {
      const response = new Response(res, { status: res.statusCode, headers: res.headers });
      decode(response).then(result => { progress(100); resolve(result); }, reject);
    });
    req.on('error', reject);
    let sent = 0;
    progress(0);
    function write() {
      if (req.destroyed) return;
      const next = Math.min(bytes.length, sent + 65536);
      req.write(bytes.subarray(sent, next), error => {
        if (error) { reject(error); return; }
        sent = next;
        progress(Math.max(0, Math.min(99, Math.floor(100 * (sent - offset) / file.length))));
        if (sent < bytes.length) write();
        else req.end();
      });
    }
    write();
  });
}

function uuid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new Error('资料编号无效');
  return value;
}

const normalized = name => name.trim().normalize('NFC').toLowerCase();

// One instance per signed-in session. No draft, file path or document list is serialized.
class CampusLibrary {
  constructor({ provider, ca, fetchService, saveVersion, savedVersion, editingAllowed, progress }) {
    this.provider = provider;
    this.ca = ca;
    this.fetchService = fetchService;
    this.saveVersion = saveVersion;
    this.editingAllowed = editingAllowed;
    this.progress = progress;
    this.savedVersion = savedVersion;
    this.enabledVersion = null;
    this.draftId = randomUUID();
    this.uncertainUploads = new Set();
    this.items = [];
    this.submission = null;
    this.queue = Promise.resolve();
    this.closed = false;
  }

  async request(resource, method = 'GET', data) {
    const h = headers(this.provider);
    if (data) h['Content-Type'] = 'application/json';
    const response = await this.fetchService(this.provider.baseUrl + '/knowledge' + resource, {
      method, headers: h, body: data ? JSON.stringify(data) : undefined, redirect: 'error',
      signal: AbortSignal.timeout(resource.endsWith('/discard') ? 5000 : 45000),
    });
    const result = await decode(response);
    if (resource === '/documents' && (!Array.isArray(result?.documents) || !Array.isArray(result?.limits?.formats) ||
        !Number.isSafeInteger(result.limits.max_file_bytes) || result.limits.max_file_bytes <= 0)) {
      throw new Error('知识库服务未返回文件限制，暂时无法添加文件。请在服务更新后刷新。');
    }
    return result;
  }

  run(action, edit = false) {
    const result = this.queue.then(async () => {
      if (this.closed) throw new Error('账号已切换');
      if (edit && (!this.editingAllowed() || this.submission)) {
        throw new Error(this.submission ? '请先确认上次提交结果' : '面试期间草稿已冻结');
      }
      return action();
    });
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  async disable() {
    this.enabledVersion = this.savedVersion = null;
    await this.saveVersion(null);
  }

  list() {
    return this.run(async () => {
      const state = await this.request('/documents');
      if (this.savedVersion && (!state.ready || state.knowledge_version !== this.savedVersion)) await this.disable();
      this.enabledVersion = this.savedVersion || null;
      return { ...state, enabled: Boolean(this.enabledVersion), draft: { items: [...this.items], submission: this.submission } };
    });
  }

  toggle(on) {
    return this.run(async () => {
      if (typeof on !== 'boolean') throw new Error('开关状态无效');
      if (!on) { await this.disable(); return false; }
      const { knowledge_version: version } = await this.request('/activate', 'POST', {});
      if (!version || typeof version !== 'string') throw new Error('服务未返回有效的知识库版本');
      await this.saveVersion(version);
      this.enabledVersion = this.savedVersion = version;
      return true;
    });
  }

  addFiles(files, replaceId) {
    return this.run(async () => {
      const { documents, limits, interview_active: frozen } = await this.request('/documents');
      if (frozen) throw new Error('面试期间草稿已冻结');
      const failures = [];
      for (const file of files) {
        if (this.closed || !this.editingAllowed()) throw new Error('上传已停止，面试期间草稿已冻结或账号已切换');
        const filename = path.basename(file);
        try {
          const existing = documents.find(d => replaceId ? d.document_id === replaceId : normalized(d.filename) === normalized(filename));
          if (replaceId && !existing) throw new Error('原文档已变更，请刷新');
          if (this.items.some(i => normalized(i.filename) === normalized(filename) || (existing && i.document_id === existing.document_id))) {
            throw new Error('本批已有该文档，请先撤回原操作');
          }
          const stat = await fs.stat(file);
          if (!stat.isFile() || !stat.size || stat.size > limits.max_file_bytes) throw new Error(reasons.invalid_document_size);
          const data = await fs.readFile(file);
          if (data.length !== stat.size) throw new Error('文件已发生变化，请重新选择');
          this.staged = true;
          let stage;
          try {
            stage = await upload(this.provider, this.ca, data, filename, this.draftId,
              percent => this.progress({ filename, percent }));
          } catch (error) {
            // An acknowledgement can be lost even if the server has stored the file.
            if (!error.definitive) this.uncertainUploads.add(this.draftId);
            throw error;
          }
          const operation = existing ? { op: 'replace', document_id: existing.document_id } : { op: 'add' };
          this.items.push({ ...operation, filename: stage.filename, stage_id: stage.stage_id });
        } catch (error) { failures.push(filename + ' · ' + error.message); }
      }
      return failures;
    }, true);
  }

  removeDocument(documentId, filename) {
    return this.run(() => {
      if (this.items.some(i => i.document_id === documentId)) throw new Error('本批已有该文档，请先撤回原操作');
      this.items.push({ op: 'delete', document_id: uuid(documentId), filename: String(filename) });
    }, true);
  }

  withdraw(id) {
    return this.run(async () => {
      const index = this.items.findIndex(i => (i.stage_id || i.document_id) === id);
      if (index < 0) return;
      if (this.items[index].stage_id) {
        try { await this.request('/staged-files/' + uuid(id) + '?draft_id=' + this.draftId, 'DELETE'); }
        catch (error) { if (![404, 410].includes(error.status)) throw error; }
      }
      this.items.splice(index, 1);
    }, true);
  }

  submit() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.run(async () => {
      if (!this.items.length) throw new Error('没有待提交修改');
      let result;
      const lookup = () => this.request('/batches/by-key/' + this.submission);
      if (this.submission) {
        try { result = await lookup(); }
        catch (error) { if (error.status !== 404) throw error; }
      }
      if (!result) {
        if (!this.editingAllowed()) throw new Error('面试期间不能提交');
        this.submission ||= randomUUID();
        const operations = this.items.map(({ filename, ...op }) => op);
        try {
          result = await this.request('/batches', 'POST', { idempotency_key: this.submission, draft_id: this.draftId, operations });
        } catch (error) {
          if (error.definitive) { this.submission = null; throw error; }
          try { result = await lookup(); }
          catch (lookupError) { throw new Error('提交结果待确认，请联网后点击「确认提交结果」', { cause: lookupError }); }
        }
      }
      this.items = [];
      this.staged = false;
      this.submission = null;
      this.draftId = randomUUID();
      await this.disable();
      return result;
    }).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  resolveFailure(action, batchId, retryCount) {
    if (!['retry', 'cancel'].includes(action)) throw new Error('不支持此操作');
    return this.run(async () => {
      const result = await this.request('/batches/' + uuid(batchId) + '/' + action, 'POST', { retry_count: retryCount });
      if (action === 'retry') await this.disable();
      return result;
    }, true);
  }

  async close() {
    this.closed = true;
    await this.queue;
    if (this.staged) this.uncertainUploads.add(this.draftId);
    this.items = [];
    await Promise.all([...this.uncertainUploads].map(id => this.request('/drafts/' + id + '/discard', 'POST', {})));
  }
}

module.exports = { CampusLibrary };
