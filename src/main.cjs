const { app, BrowserWindow, ipcMain, protocol, net, session, desktopCapturer, dialog, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
const { MAX_AUDIO_BYTES, DEFAULT_CONFIG, ANSWER_SKILLS, resolveSystemPrompt, validateConfig, loadConfig, saveConfig, publicConfig, transcribe, streamAnswer } = require('./core.cjs');
const { KnowledgeStore } = require('./knowledge.cjs');

const root = path.resolve(__dirname, '..');
const configFile = path.join(root, 'local-data', 'config.local.json');
const assets = new Set(['index.html', 'styles.css', 'renderer.js', 'audio.js', 'pcm-worklet.js', 'knowledge.js']);
protocol.registerSchemesAsPrivileged([{ scheme: 'workbench', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setName('InterviewMate');
require('node:fs').mkdirSync(path.join(root, 'local-data', 'electron'), { recursive: true });
app.setPath('userData', path.join(root, 'local-data', 'electron'));
let window, config, knowledge, answerController;
const asrControllers = new Set();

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
  config = await loadConfig(configFile);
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
  handle('config:get', () => ({ config: publicConfig(config), answerSkills: ANSWER_SKILLS, knowledge: knowledge.snapshot(), configFile, version: app.getVersion() }));
  handle('config:save', async input => {
    const next = validateConfig(input);
    for (const kind of ['asr', 'ai']) if (!next[kind].apiKey) next[kind].apiKey = config[kind].apiKey;
    await saveConfig(configFile, next);
    config = next;
    return publicConfig(config);
  });
  handle('config:reset', async () => {
    const next = structuredClone(DEFAULT_CONFIG);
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
    if (!input || !(input.pcm instanceof ArrayBuffer) || !input.pcm.byteLength || input.pcm.byteLength > MAX_AUDIO_BYTES || input.pcm.byteLength % 2) throw new Error('音频必须为不超过 30 秒的 16 kHz 单声道 Int16 PCM');
    const controller = new AbortController(); asrControllers.add(controller);
    const start = performance.now();
    try { return { text: await transcribe(config.asr, Buffer.from(input.pcm), controller.signal), elapsedMs: Math.round(performance.now() - start) }; }
    finally { asrControllers.delete(controller); }
  });
  handle('answer:start', input => {
    if (!input || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 20000) throw new Error('请输入 1–20000 字符的问题');
    if (answerController) throw new Error('上一条回答尚未结束，请先停止生成');
    if (!config.ai.baseUrl || !config.ai.model) throw new Error('AI 接口未配置，请先到接口设置填写地址和模型名');
    const controller = new AbortController(); answerController = controller;
    const start = performance.now(); let firstMs;
    const references = knowledge.forAnswer(input.question.trim());
    emit({ type: 'knowledge', ...references });
    streamAnswer(config.ai, input.question.trim(), resolveSystemPrompt(config.practice), delta => {
      if (firstMs === undefined) firstMs = Math.round(performance.now() - start);
      emit({ type: 'delta', delta, firstMs });
    }, controller.signal, references).then(() => emit({ type: 'done', totalMs: Math.round(performance.now() - start), firstMs }))
      .catch(error => emit({ type: controller.signal.aborted ? 'cancelled' : 'error', message: controller.signal.aborted ? '已停止生成' : error.message }))
      .finally(() => { if (answerController === controller) answerController = undefined; });
    return { started: true };
  });
  handle('answer:stop', () => { answerController?.abort(); return { stopped: true }; });
  Menu.setApplicationMenu(null);
  window = new BrowserWindow({
    width: 1380, height: 900, minWidth: 940, minHeight: 660,
    title: 'InterviewMate · 演练台', backgroundColor: '#faf9f5', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('render-process-gone', (_event, details) => console.error('页面进程退出:', details.reason));
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => { answerController?.abort(); for (const c of asrControllers) c.abort(); window = undefined; });
  await window.loadURL('workbench://app/index.html');
  console.log('演练台已启动；未配置接口时不会请求外部 AI 或 ASR 服务。');
}).catch(error => { console.error(error.message); dialog.showErrorBox('演练台启动失败', error.message); app.quit(); });
app.on('window-all-closed', () => app.quit());
