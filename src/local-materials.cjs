const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { saveConfig } = require('./core.cjs');

const MAX_TEXT_BYTES = 1024 * 1024;
const MARKDOWN_EXTENSIONS = ['md', 'markdown'];

function validateDocuments(documents) {
  if (!Array.isArray(documents)) throw new Error('本机资料文件格式不正确');
  let size = 0;
  for (const item of documents) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 255 ||
        /[\0\r\n]/.test(item.name)) throw new Error('请填写有效的资料名称');
    if (typeof item.text !== 'string' || !item.text.trim() || item.text.includes('\0')) {
      throw new Error(item.name + ' · 请填写有效的 Markdown 正文');
    }
    size += Buffer.byteLength(item.text);
    if (size > MAX_TEXT_BYTES) throw new Error('全部资料的正文合计不能超过 1 MiB，请精简后再保存');
  }
}

class LocalMaterials {
  constructor(file, onSelectionChange) {
    this.file = file;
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
  }

  state() {
    return { documents: this.documents, activeId: this.activeId };
  }

  enable(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('资料开关无效');
    if (enabled && !this.documents.length) throw new Error('请先添加个人资料');
    if (enabled || this.activeId) this.onSelectionChange?.();
    this.activeId = enabled ? randomUUID() : undefined;
    return this.state();
  }

  // A queued question may only use the exact set the user enabled when submitting it.
  forQuestion(id) {
    if (id === undefined) return;
    if (!this.activeId || id !== this.activeId) throw new Error('资料设置已变更，请确认后重新提问');
    return this.documents.map(item => item.text);
  }

  async save(documents) {
    validateDocuments(documents);
    await saveConfig(this.file, documents);
    this.documents = documents;
    return this.enable(false);
  }

  async importMarkdown(files) {
    const documents = [];
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    for (const file of files) {
      const name = path.basename(file);
      if (!MARKDOWN_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) {
        throw new Error(name + ' · 仅支持 Markdown 文件（.md、.markdown）');
      }
      const info = await fs.stat(file);
      if (!info.isFile()) throw new Error(name + ' · 请选择文件');
      bytes += info.size;
      if (bytes > MAX_TEXT_BYTES) throw new Error('所选 Markdown 文件合计不能超过 1 MiB');
      const buffer = await fs.readFile(file);
      let text;
      try { text = decoder.decode(buffer); }
      catch { throw new Error(name + ' · 请先将文件另存为 UTF-8 编码'); }
      documents.push({ name, text });
    }
    return this.add(documents);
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

module.exports = { LocalMaterials, MARKDOWN_EXTENSIONS };
