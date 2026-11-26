const { app, BrowserWindow, ipcMain, protocol, net, session, desktopCapturer, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
const { MAX_AUDIO_BYTES, DEFAULT_CONFIG, ANSWER_SKILLS, resolveSystemPrompt, validateConfig, loadConfig, saveConfig, hasServiceConfig, publicConfig, headers, transcribeResult } = require('./core.cjs');
const { KnowledgeStore } = require('./knowledge.cjs');
const { ServerAnswers } = require('./server-answers.cjs');
const { BusinessSession } = require('./business-session.cjs');

const root = path.resolve(__dirname, '..');
const configFile = path.join(root, 'local-data', 'config.local.json');
const SERVICE_REQUIRED = '请先登录校内账号，或配置旧版个人访问密钥';
const assets = new Set(['index.html', 'styles.css', 'renderer.js', 'audio.js', 'pcm-worklet.js', 'knowledge.js']);
protocol.registerSchemesAsPrivileged([{ scheme: 'workbench', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setName('InterviewMate');
require('node:fs').mkdirSync(path.join(root, 'local-data', 'electron'), { recursive: true });
app.setPath('userData', path.join(root, 'local-data', 'electron'));
let window, config, knowledge;
const asrControllers = new Set();
const answerControllers = new Map();
const serverAnswers = new ServerAnswers();
const business = new BusinessSession(path.join(root, 'local-data', 'device-credential'), state => {
  if (window && !window.isDestroyed()) window.webContents.send('business:state', state);
});

function answerContext() {
  const sources = config.practice.serverKnowledge ? { enabled: false, strict: false, topK: 5, chunks: [] } : knowledge.forServer();
  return { systemPrompt: resolveSystemPrompt(config.practice), styleName: ANSWER_SKILLS.find(skill => skill.id === config.practice.answerSkill).name, knowledge: sources };
}

async function serverDocuments(provider, options = {}) {
  if (!hasServiceConfig(provider)) throw new Error(SERVICE_REQUIRED);
  const response = await fetch(`${provider.baseUrl}/knowledge/documents`, {
    ...options, headers: headers(provider), signal: AbortSignal.timeout(45000),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.detail?.message || `服务端知识库返回 HTTP ${response.status}`);
  return value;
}

function timedEvents(controller, id) {
  const start = performance.now();
  let firstMs;
  return event => {
    if (controller.signal.aborted) return;
    if (event.type === 'delta' && event.delta.trim() && firstMs === undefined) firstMs = Math.round(performance.now() - start);
    emit({ ...event, id, firstMs, totalMs: Math.round(performance.now() - start) });
  };
}

function isRequestId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

function ownPage(url) {
  try { const u = new URL(url); return u.protocol === 'workbench:' && u.hostname === 'app'; }
  catch { return false; }
}

function handle(name, action) {
  ipcMain.handle(name, async (event, value) => {
    if (event.sender !== window?.webContents || !ownPage(event.senderFrame.url)) throw new Error('拒绝非工作台页面请求');
    return action(value);
  });
}

function emit(value) {
  if (window && !window.isDestroyed()) window.webContents.send('answer:event', value);
}

app.whenReady().then(async () => {
  config = await loadConfig(configFile, { saveMigration: true });
  knowledge = await KnowledgeStore.open(path.join(root, 'local-data', 'knowledge.json'));
  protocol.handle('workbench', request => {
    const url = new URL(request.url);
    const file = url.pathname.slice(1) || 'index.html';
    if (url.hostname !== 'app' || !assets.has(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(__dirname, 'ui', file)).href);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) => contents === window?.webContents && ownPage(origin) && ['media', 'display-capture'].includes(permission));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed = contents === window?.webContents && ownPage(details.requestingUrl);
    callback(allowed && (permission === 'display-capture' || (permission === 'media' && !details.mediaTypes?.includes('video'))));
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!request.userGesture || !ownPage(request.securityOrigin)) return callback(null);
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) return callback(null);
      callback({ video: sources[0], audio: 'loopback' });
    } catch (error) { console.error('系统音频采集失败:', error.message); callback(null); }
  });
  handle('config:get', () => ({
    config: publicConfig(config), answerSkills: ANSWER_SKILLS, knowledge: knowledge.snapshot(), configFile, version: app.getVersion(), business: business.state(),
    windowPrivacy: window.isContentProtected(),
  }));
  handle('window:privacy', enabled => {
    if (typeof enabled !== 'boolean') throw new Error('窗口隐私设置无效');
    window.setContentProtection(enabled);
    return window.isContentProtected();
  });
  handle('config:save', async input => {
    const next = validateConfig(input);
    business.assertSameEndpoint(next.asr.baseUrl);
    next.practice.serverKnowledge = config.practice.serverKnowledge;
    if (!next.asr.apiKey && next.asr.baseUrl === config.asr.baseUrl) next.asr.apiKey = config.asr.apiKey;
    await saveConfig(configFile, next);
    config = next;
    return publicConfig(config);
  });
  handle('config:reset', async () => {
    const next = structuredClone(DEFAULT_CONFIG);
    business.assertSameEndpoint(next.asr.baseUrl);
    await saveConfig(configFile, next); config = next;
    return publicConfig(config);
  });
  handle('skills:save', async input => {
    if (!input || typeof input.answerSkill !== 'string') throw new Error('请选择回答风格 Skill');
    const next = validateConfig({ ...config, practice: { ...config.practice, answerSkill: input.answerSkill, systemPrompt: input.systemPrompt } });
    await saveConfig(configFile, next);
    config = next;
    return config.practice;
  });
  handle('business:register', credentials => business.register(config.asr.baseUrl, credentials));
  handle('business:login', credentials => business.login(config.asr.baseUrl, credentials));
  handle('business:logout', () => business.logout());
  handle('business:balance', () => business.refreshBalance());
  handle('business:start', () => business.start());
  handle('business:end', () => business.end());
  handle('knowledge:get', () => knowledge.snapshot());
  handle('knowledge:create', input => knowledge.createCollection(input));
  handle('knowledge:update', input => knowledge.updateCollection(input));
  handle('knowledge:delete', id => knowledge.deleteCollection(id));
  handle('knowledge:document', input => knowledge.getDocument(input));
  handle('knowledge:save-document', input => knowledge.saveDocument(input));
  handle('knowledge:enable-document', input => knowledge.setDocumentEnabled(input));
  handle('knowledge:delete-document', input => knowledge.deleteDocument(input));
  handle('knowledge:settings', input => knowledge.saveSettings(input));
  handle('knowledge:search', question => knowledge.search(question));
  handle('server-knowledge:list', async () => ({
    ...(await serverDocuments(business.provider(config.asr))), enabled: config.practice.serverKnowledge,
  }));
  handle('server-knowledge:toggle', async enabled => {
    if (typeof enabled !== 'boolean') throw new Error('知识库开关无效');
    if (enabled) await serverDocuments(business.provider(config.asr));
    const next = { ...config, practice: { ...config.practice, serverKnowledge: enabled } };
    await saveConfig(configFile, next);
    config = next;
    return enabled;
  });
  handle('server-knowledge:upload', async kind => {
    if (!['reference', 'experience'].includes(kind)) throw new Error('请选择资料类别');
    const provider = business.provider(config.asr);
    const selected = await dialog.showOpenDialog(window, {
      title: '选择要上传到个人知识库的文件', properties: ['openFile'],
      filters: [{ name: '知识库资料', extensions: ['pdf', 'docx', 'md'] }],
    });
    if (selected.canceled) return null;
    const file = selected.filePaths[0];
    const limit = 15 * 1024 * 1024;
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error('文件须非空且不超过 15 MiB');
    const data = await fs.readFile(file);
    if (!data.length || data.length > limit) throw new Error('文件须非空且不超过 15 MiB');
    const form = new FormData();
    form.set('file', new Blob([data]), path.basename(file));
    form.set('kind', kind);
    return serverDocuments(provider, { method: 'POST', body: form });
  });
  handle('knowledge:import', async collectionId => {
    const selection = await dialog.showOpenDialog(window, { title: '导入知识库资料', properties: ['openFile', 'multiSelections'], filters: [{ name: '知识库资料', extensions: ['pdf', 'docx', 'md', 'txt'] }] });
    const errors = []; let imported = 0;
    if (!selection.canceled) for (const file of selection.filePaths) {
      try {
        const snapshot = await knowledge.importFile(collectionId, file);
        if (collectionId === undefined) collectionId = snapshot.collections.at(-1).id;
        imported++;
      }
      catch (error) { errors.push(`${path.basename(file)}：${error.message}`); }
    }
    return { snapshot: knowledge.snapshot(), imported, errors };
  });
  handle('audio:transcribe', async input => {
    if (!input || !(input.pcm instanceof ArrayBuffer) || !input.pcm.byteLength || input.pcm.byteLength > MAX_AUDIO_BYTES || input.pcm.byteLength % 2) throw new Error('音频必须为不超过 5 分钟的 16 kHz 单声道 Int16 PCM');
    const provider = business.provider(config.asr, true);
    if (!hasServiceConfig(provider)) throw new Error(SERVICE_REQUIRED);
    if (!isRequestId(input.id)) throw new Error('无效的题目编号');
    const controller = new AbortController(); asrControllers.add(controller);
    const start = performance.now();
    try {
      const result = await transcribeResult(provider, Buffer.from(input.pcm), controller.signal, input.id);
      return { text: result.text, requestId: result.request_id, elapsedMs: Math.round(performance.now() - start) };
    } finally { asrControllers.delete(controller); }
  });
  handle('answer:start', input => {
    if (!input || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 20000) throw new Error('请输入 1–20000 字符的问题');
    const provider = business.provider(config.asr, true);
    if (!hasServiceConfig(provider)) throw new Error(SERVICE_REQUIRED);
    const { id, requestId } = input;
    if (!isRequestId(id) || (requestId !== undefined && !isRequestId(requestId))) throw new Error('无效的题目或转写编号');
    if (answerControllers.has(id)) throw new Error('此题正在回答');
    const context = answerContext();
    const controller = new AbortController();
    answerControllers.set(id, controller);
    serverAnswers.answer(provider, context, input.question.trim(), timedEvents(controller, id), controller.signal,
      { question_id: id, request_id: requestId }, config.practice.serverKnowledge)
      .catch(error => emit({ id, type: controller.signal.aborted ? 'cancelled' : 'error',
        message: controller.signal.aborted ? '已停止生成' : error.message }))
      .finally(() => answerControllers.delete(id));
    return { started: true };
  });
  handle('answer:stop', id => {
    if (id === undefined) for (const controller of answerControllers.values()) controller.abort();
    else answerControllers.get(id)?.abort();
    return { stopped: true };
  });
  Menu.setApplicationMenu(null);
  window = new BrowserWindow({
    width: 1380, height: 900, minWidth: 940, minHeight: 660,
    title: 'InterviewMate · 面试助理', backgroundColor: '#faf9f5', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.shift || input.meta) return;
    if (input.key !== 'ArrowUp' && input.key !== 'ArrowDown') return;
    event.preventDefault();
    const opacityPercent = Math.round(window.getOpacity() * 100);
    const step = input.key === 'ArrowUp' ? -10 : 10;
    window.setOpacity(Math.max(20, Math.min(100, opacityPercent + step)) / 100);
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('render-process-gone', (_event, details) => console.error('页面进程退出:', details.reason));
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    for (const c of asrControllers) c.abort();
    for (const controller of answerControllers.values()) controller.abort();
    window = undefined;
  });
  await window.loadURL('workbench://app/index.html');
  console.log('面试助理已启动；未配置接口时不会请求外部 AI 或 ASR 服务。');
}).catch(error => { console.error(error.message); dialog.showErrorBox('面试助理启动失败', error.message); app.quit(); });
app.on('window-all-closed', () => app.quit());
