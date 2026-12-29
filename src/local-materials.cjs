const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { saveConfig } = require('./core.cjs');
const { indexMaterials } = require('./material-search.cjs');

const MAX_TEXT_BYTES = 1024 * 1024;
const MATERIAL_EXTENSIONS = ['md', 'markdown', 'pdf', 'docx'];

function validateDocuments(documents) {
  if (!Array.isArray(documents)) throw new Error('本机资料文件格式不正确');
  let size = 0;
  for (const item of documents) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 255 ||
        /[\0\r\n]/.test(item.name)) throw new Error('请填写有效的资料名称');
    if (typeof item.text !== 'string' || !item.text.trim() || item.text.includes('\0')) {
      throw new Error(item.name + ' · 请填写有效的资料正文');
    }
    size += Buffer.byteLength(item.text);
    if (size > MAX_TEXT_BYTES) throw new Error('全部资料的正文合计不能超过 1 MiB，请精简后再保存');
  }
}

class LocalMaterials {
  constructor(file, onSelectionChange, cMaps) {
    this.file = file;
    this.cMaps = cMaps;
    this.onSelectionChange = onSelectionChange;
    this.documents = [];
  }

  async load() {
    let contents;
    try { contents = await fs.readFile(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    const documents = JSON.parse(contents);
    validateDocuments(documents);
    this.documents = documents;
    this.lookup = indexMaterials(documents);
  }

  state() {
    return { documents: this.documents, activeId: this.activeId };
  }

  enable(enabled, mode = 'full') {
    if (typeof enabled !== 'boolean') throw new Error('资料开关无效');
    if (!['smart', 'full', 'tool'].includes(mode)) throw new Error('资料使用方式无效');
    if (enabled && !this.documents.length) throw new Error('请先添加个人资料');
    if (enabled || this.activeId) this.onSelectionChange?.();
    this.activeId = enabled ? randomUUID() : undefined;
    this.mode = enabled ? mode : undefined;
    return this.state();
  }

  // A queued question may only use the exact set the user enabled when submitting it.
  checkSelection(id) {
    if (!this.activeId || id !== this.activeId) throw new Error('资料设置已变更，请确认后重新提问');
  }

  forQuestion(id) {
    if (id === undefined) return;
    this.checkSelection(id);
    return this.documents.map(item => item.text);
  }

  questionContext(id) {
    if (id === undefined) return {};
    if (this.mode === 'full') return { materials: this.forQuestion(id) };
    this.checkSelection(id);
    return {
      retrieval: this.mode,
      lookup: (query, previous, original) => {
        this.checkSelection(id);
        return this.lookup(query, previous, original);
      },
    };
  }

  async save(documents) {
    validateDocuments(documents);
    const lookup = indexMaterials(documents);
    await saveConfig(this.file, documents);
    this.documents = documents;
    this.lookup = lookup;
    return this.enable(false);
  }

  async importFiles(files) {
    const { documents, warnings } = await new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'material-import.cjs'), {
        workerData: { files, extensions: MATERIAL_EXTENSIONS, budget: MAX_TEXT_BYTES, cMaps: this.cMaps },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => { if (code) reject(new Error('文档读取进程已退出')); });
    });
    if (new Set(documents.map(item => item.name)).size !== documents.length) {
      throw new Error('本次选择了同名文件，请分别重命名后导入');
    }
    const state = await this.add(documents);
    return warnings.length ? { ...state, warnings } : state;
  }

  async add(items) {
    const next = new Map(this.documents.map(item => [item.name, item]));
    for (const { name, text } of items) next.set(name, { name, text });
    return this.save([...next.values()]);
  }

  remove(name) {
    if (!this.documents.some(item => item.name === name)) throw new Error('未找到该资料');
    return this.save(this.documents.filter(item => item.name !== name));
  }
}

module.exports = { LocalMaterials, MATERIAL_EXTENSIONS };
