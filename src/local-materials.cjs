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

function validateRole(role, documents) {
  if (!role || typeof role.name !== 'string' || !role.name.trim() || role.name !== role.name.trim() ||
      role.name.length > 40 || /[\0\r\n]/.test(role.name)) throw new Error('请填写 1–40 字符的岗位名称');
  if (!Array.isArray(role.names) || new Set(role.names).size !== role.names.length ||
      role.names.some(name => !documents.some(doc => doc.name === name))) throw new Error('岗位资料已变更，请重新选择');
  if (typeof role.profile !== 'string' || role.profile.length > 800 ||
      typeof role.notes !== 'string' || role.notes.length > 400) throw new Error('个人画像最多 800 字符，复盘提醒最多 400 字符');
}

class LocalMaterials {
  constructor(file, onSelectionChange, cMaps) {
    this.file = file;
    this.cMaps = cMaps;
    this.onSelectionChange = onSelectionChange;
    this.documents = [];
    this.roles = [];
    this.selectedRole = '';
  }

  async load() {
    let contents;
    try { contents = await fs.readFile(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    const saved = JSON.parse(contents);
    const { documents, roles, selectedRole } = Array.isArray(saved) ? { documents: saved, roles: [], selectedRole: '' } : saved;
    validateDocuments(documents);
    if (!Array.isArray(roles)) throw new Error('岗位列表格式不正确');
    for (const role of roles) validateRole(role, documents);
    if (new Set(roles.map(role => role.name)).size !== roles.length ||
        (selectedRole !== '' && !roles.some(role => role.name === selectedRole))) throw new Error('岗位选择无效');
    this.documents = documents;
    this.roles = roles;
    this.selectedRole = selectedRole;
  }

  state() {
    return { documents: this.documents, roles: this.roles, selectedRole: this.selectedRole, activeId: this.activeId };
  }

  async changeRole({ action, name, role }) {
    if (action === 'save') {
      validateRole(role, this.documents);
      if (!role.names.length && !role.profile.trim() && !role.notes.trim()) throw new Error('请勾选资料、填写画像或添加提醒');
      if (this.roles.some(item => item.name === role.name && item.name !== name)) throw new Error('已有同名岗位，请换一个名称');
      if (name && !this.roles.some(item => item.name === name)) throw new Error('未找到原岗位');
      const next = name ? this.roles.map(item => item.name === name ? role : item) : [...this.roles, role];
      return this.save(this.documents, next, role.name);
    }
    if (action === 'select' && name === '') return this.save(this.documents, this.roles, '');
    if (!this.roles.some(item => item.name === name)) throw new Error('未找到该岗位');
    if (action === 'select') return this.save(this.documents, this.roles, name);
    if (action === 'remove') return this.save(this.documents, this.roles.filter(item => item.name !== name),
      this.selectedRole === name ? '' : this.selectedRole);
    throw new Error('无效的岗位操作');
  }

  enable(enabled, mode = 'full', codex = true) {
    if (typeof enabled !== 'boolean') throw new Error('资料开关无效');
    if (!['native', 'smart', 'full', 'tool'].includes(mode)) throw new Error('资料使用方式无效');
    const role = enabled && codex ? this.roles.find(item => item.name === this.selectedRole) : undefined;
    const selected = role ? this.documents.filter(doc => role.names.includes(doc.name)) : this.documents;
    if (enabled && !selected.length && !role?.profile && !role?.notes) throw new Error('请先添加个人资料或填写岗位画像');
    if (enabled || this.activeId) this.onSelectionChange?.();
    this.role = role;
    this.selected = enabled ? selected : undefined;
    this.lookup = enabled && ['smart', 'tool'].includes(mode) && selected.length ? indexMaterials(selected) : undefined;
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
    return this.selected.map(item => item.text);
  }

  questionContext(id) {
    if (id === undefined) return {};
    this.checkSelection(id);
    const role = this.role;
    const fixed = role ? { roleContext: { name: role.name, profile: role.profile, notes: role.notes } } : {};
    if (this.mode === 'native') {
      return { ...fixed, retrieval: 'native', documents: () => {
        this.checkSelection(id);
        return this.selected;
      } };
    }
    if (!this.lookup) return { ...fixed, materials: this.selected.map(item => item.text) };
    return {
      ...fixed,
      retrieval: this.mode,
      lookup: (query, previous, original) => {
        this.checkSelection(id);
        return this.lookup(query, previous, original);
      },
    };
  }

  async save(documents, roles = this.roles, selectedRole = this.selectedRole) {
    validateDocuments(documents);
    await saveConfig(this.file, roles.length ? { documents, roles, selectedRole } : documents);
    this.documents = documents;
    this.roles = roles;
    this.selectedRole = selectedRole;
    return this.enable(false);
  }

  async importFiles(files, root) {
    const { documents, warnings } = await new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'material-import.cjs'), {
        workerData: { files, extensions: MATERIAL_EXTENSIONS, budget: MAX_TEXT_BYTES, cMaps: this.cMaps },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => { if (code) reject(new Error('文档读取进程已退出')); });
    });
    if (root) documents.forEach((item, i) => { item.name = path.relative(root, files[i]); });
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
    const roles = this.roles.map(role => ({ ...role, names: role.names.filter(n => n !== name) }));
    return this.save(this.documents.filter(item => item.name !== name), roles);
  }
}

async function folderFiles(root) {
  const files = [];
  async function visit(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || entry.name === 'node_modules') continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile() && MATERIAL_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) files.push(file);
    }
  }
  await visit(root);
  return files;
}

module.exports = { LocalMaterials, MATERIAL_EXTENSIONS, folderFiles };
