const { app, BrowserWindow, ipcMain, protocol, net, session, desktopCapturer, dialog, Menu, safeStorage, shell } = require('electron');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
const { platform, release } = require('node:os');
const { MAX_AUDIO_BYTES, DEFAULT_CONFIG, ANSWER_SKILLS, resolveSystemPrompt, validateConfig, loadConfig, hasServiceConfig, publicConfig, headers, transcribeResult, pcmToWav } = require('./core.cjs');
const { INTERVIEW_LANGUAGES, answerLanguage } = require('./interview-languages.cjs');
const { BilingualStream } = require('./bilingual-stream.cjs');
const { ServerAnswers } = require('./server-answers.cjs');
const { BusinessSession } = require('./business-session.cjs');
const { createCampusConnection, loadCampusConnection } = require('./campus-connection.cjs');
const { InterviewRecords } = require('./interview-records.cjs');
const { AccountPreferences, accountKey } = require('./account-preferences.cjs');
const { CampusLibrary } = require('./knowledge-batches.cjs');
const { parseUpdateChannel, checkUpdate, downloadUpdate } = require('./updates.cjs');

app.setName('InterviewMate');
const root = path.resolve(__dirname, '..');
const workspaceData = app.isPackaged ? app.getPath('userData') : path.join(root, 'local-data');
const demoMode = !app.isPackaged && existsSync(path.join(workspaceData, 'https-demo.enabled'));
const dataDirectory = demoMode ? path.join(workspaceData, 'https-demo-data') : workspaceData;
const configFile = path.join(dataDirectory, 'config.local.json');
const SERVICE_REQUIRED = '请检查校内服务地址和转写模型配置';
const assets = new Set([
  'index.html', 'styles.css', 'artwork.css', 'renderer.js', 'audio.js', 'pcm-worklet.js', 'knowledge.js',
  'mucha-login-background.jpg', 'mucha-season-wordmarks.png',
  'fonts/Aubrey-Regular.ttf',
  'art/mucha-20950262.webp',
  'art/mucha-8314370.webp',
  'art/mucha-20950315.webp',
  'art/mucha-20950265.webp',
  'art/mucha-8314215.webp',
  'art/mucha-16125934.webp',
]);
protocol.registerSchemesAsPrivileged([{ scheme: 'workbench', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
mkdirSync(path.join(dataDirectory, 'electron'), { recursive: true });
app.setPath('userData', path.join(dataDirectory, 'electron'));
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
let window, config, sharedConfig, library, campusCa, business, serverAnswers, fetchService, preferenceKey;
app.on('second-instance', () => { window?.show(); window?.focus(); });
const records = new InterviewRecords(path.join(dataDirectory, 'interview-records'));
const preferences = new AccountPreferences(path.join(dataDirectory, 'account-preferences.json'));
const diagnostics = [];
let recordedScene, settledScene;
const recordsWarnings = new WeakMap();
let update = { message: '更新通道未配置' }, installingUpdate = false;
const asrControllers = new Set();
const answerControllers = new Map();

function serviceErrorMessage(error) {
  const message = error.message;
  const host = new URL(config.asr.baseUrl).hostname;
  if (error.address || error.hostname || /:\/\//.test(message) || message.toLowerCase().includes(host)) {
    return '服务请求失败，请检查网络或联系管理员';
  }
  return message;
}

async function accountResult(action) {
  let failure;
  try { await action(); }
  catch (error) { failure = error; }
  try {
    if (business.account) {
      const key = accountKey(business.account, demoMode);
      if (preferenceKey !== key) {
        const defaults = { practice: DEFAULT_CONFIG.practice, hotwords: '', windowPrivacy: false, windowOpacity: 1 };
        const legacy = { ...defaults, practice: sharedConfig.practice, hotwords: sharedConfig.asr.hotwords };
        config = { asr: { ...sharedConfig.asr, hotwords: '' }, practice: structuredClone(defaults.practice) };
        const saved = await preferences.load(key, legacy, defaults);
        if (!business.account || accountKey(business.account, demoMode) !== key) return { business: business.state() };
        config = validateConfig({
          asr: { ...sharedConfig.asr, hotwords: saved.hotwords },
          practice: { ...saved.practice, autoAsk: DEFAULT_CONFIG.practice.autoAsk },
        });
        if (window.isContentProtected() !== (saved.windowPrivacy === true)) window.setContentProtection(saved.windowPrivacy === true);
        const opacity = typeof saved.windowOpacity === 'number' && saved.windowOpacity >= 0.2 && saved.windowOpacity <= 1 ? saved.windowOpacity : 1;
        if (window.getOpacity() !== opacity) window.setOpacity(opacity);
        preferenceKey = key;
        const account = business.account;
        const libraryKey = 'kb-' + accountKey({ ...account, username: account.userId }, demoMode);
        const preference = await preferences.load(libraryKey, {}, {});
        if (business.account !== account) return { business: business.state() };
        library = new CampusLibrary({
          provider: { baseUrl: account.baseUrl, apiKey: account.token }, ca: campusCa, fetchService,
          savedVersion: preference.enabledVersion,
          saveVersion: enabledVersion => preferences.save(libraryKey, { enabledVersion }),
          editingAllowed: () => business.account === account && !business.interview && !business.balanceRefreshFailed,
          progress: data => {
            if (business.account === account && window && !window.isDestroyed()) window.webContents.send('server-knowledge:progress', data);
          },
        });
      }
    }
  } catch (error) { failure ||= new Error('读取本地账号设置失败，请检查数据目录', { cause: error }); }
  return { business: business.state(), ...(failure && { error: { code: failure.code, message: serviceErrorMessage(failure) } }) };
}

async function savePersonalSettings(next, windowPrivacy = window.isContentProtected()) {
  const account = business.account;
  const key = accountKey(account, demoMode);
  await preferences.save(key, { practice: next.practice, hotwords: next.asr.hotwords, windowPrivacy });
  if (business.account === account) config = next;
}

function logRequest(name, status, details) {
  diagnostics.push({ time: new Date().toISOString(), operation: name, status, ...details });
  if (diagnostics.length > 150) diagnostics.shift();
}

function updateStatus() { return { message: update.message, available: Boolean(update.available) }; }

async function refreshUpdate(campus) {
  if (!app.isPackaged || !campus?.updates) return;
  try {
    const channel = parseUpdateChannel(campus.updates);
    update = await checkUpdate(channel, {
      version: app.getVersion(), arch: process.arch, windowsBuild: Number(release().split('.')[2]),
    }, fetchService);
  } catch (error) { update = { message: '更新检查失败 · ' + serviceErrorMessage(error) }; }
  if (window && !window.isDestroyed()) window.webContents.send('update:status', updateStatus());
}

function answerSettings(suffix, compare) {
  const skill = ANSWER_SKILLS.find(item => item.id === config.practice.answerSkill);
  let systemPrompt = resolveSystemPrompt(config.practice);
  let styleName = skill.name + suffix;
  if (compare) {
    // Older servers pass the style through without installing the bilingual line protocol.
    const format = `

【本题排版】${styleName}。必须保留以下方括号标记，每行一个标记，标记后直接写正文，不寒暄或解释格式。
[Q]若 question 有外语发言，首行必须给出其简体中文意思（包括陈述、情景铺垫和没有问号的对话）。翻译对方原话，不能用回答的译文代替。纯中文或仅夹外语技术名词时省略此行。
[A]一句目标语言回答
[Z]上一句的中文翻译
每个 [A] 后立即换行给出 [Z]，然后才写下一句，禁止整段答完再翻译。[C] 用于单独成行的代码或公式，只写一次。`;
    // Keep a long custom preference intact within the existing 12,000-character limit.
    if (systemPrompt.length + format.length <= 12000) systemPrompt += format;
    else styleName = skill.name + ' · 先[Q]外语原话中文意译，逐行交替[A]主答[Z]中译' + suffix;
  }
  return { systemPrompt, styleName };
}

async function releaseDraft() {
  const previous = library;
  library = undefined;
  if (!previous) return;
  try { await previous.close(); }
  catch (error) { logRequest('knowledge:discard', 'deferred', { code: error.status || error.name }); }
}

function currentLibrary() {
  business.requireOnlineAccess();
  if (!library) throw new Error('请重新登录后查看个人知识库');
  return library;
}

function timedEvents(controller, id) {
  const start = performance.now();
  let queuedMs, modelStartMs, firstMs, answerRequestId;
  return event => {
    if (controller.signal.aborted) return;
    const totalMs = Math.round(performance.now() - start);
    answerRequestId ??= event.answer_request_id;
    if (event.type === 'queued') queuedMs = totalMs;
    if (event.type === 'start') modelStartMs = totalMs;
    if (event.type === 'delta' && event.delta.trim()) firstMs ??= totalMs;
    if (event.type === 'done' || event.type === 'error') {
      logRequest('answer:stream', event.type === 'done' ? 'ok' : 'failed', {
        answerRequestId, queuedMs, modelStartMs, firstMs, totalMs, code: event.code, transportCode: event.transportCode,
      });
    }
    emit({ ...event, id, firstMs, totalMs });
  };
}

function isRequestId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

function ownPage(url) {
  try { const u = new URL(url); return u.protocol === 'workbench:' && u.hostname === 'app'; }
  catch { return false; }
}

function handle(name, action, { beforeLogin = false } = {}) {
  ipcMain.handle(name, async (event, value) => {
    if (event.sender !== window?.webContents || !ownPage(event.senderFrame.url)) throw new Error('拒绝非工作台页面请求');
    if (!beforeLogin && !business.signedIn) throw new Error('请先登录校内账号');
    try {
      const result = await action(value);
      logRequest(name, result?.error ? 'failed' : 'ok');
      return result;
    } catch (error) {
      logRequest(name, 'failed');
      const message = serviceErrorMessage(error);
      if (message !== error.message) throw new Error(message);
      throw error;
    }
  });
}

function emit(value) {
  if (business.signedIn && window && !window.isDestroyed()) window.webContents.send('answer:event', value);
}

function rememberRecord(account, work) {
  work.catch(error => {
    const warning = ['ENOSPC', 'EDQUOT'].includes(error.code) || error.errcode === 13
      ? '本地磁盘空间不足，部分面试记录未能保存，请清理空间。'
      : '部分面试记录未能保存，请检查本地目录';
    if (recordsWarnings.get(account) !== warning) {
      recordsWarnings.set(account, warning);
      if (account === business.account && window && !window.isDestroyed()) window.webContents.send('records:warning', warning);
    }
    console.error(warning, error.message);
  });
}

if (primaryInstance) app.whenReady().then(async () => {
  let campus;
  if (demoMode) {
    const { startLocalHttpsDemo } = require('../scripts/local-https.cjs');
    const demo = await startLocalHttpsDemo(dataDirectory);
    app.once('will-quit', event => {
      event.preventDefault();
      demo.close().catch(error => console.error(error.message)).finally(() => app.quit());
    });
    campus = createCampusConnection(demo.profile);
  } else {
    const directory = app.isPackaged ? path.join(app.getPath('appData'), 'InterviewMate') : root;
    if (app.isPackaged) await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, 'campus-connection.json');
    campus = await loadCampusConnection(file);
    if (!campus) {
      await dialog.showMessageBox({
        type: 'info', title: 'InterviewMate', message: '请先配置面试服务',
        detail: '请用文本编辑器打开以下文件，将 baseUrl 设为自己的 HTTPS 服务地址（路径为 /v1），保存后重新启动。\n\n' + file,
      });
      app.quit();
      return;
    }
  }
  fetchService = campus.fetch;
  campusCa = campus.ca;
  config = await loadConfig(configFile);
  config.asr = { ...config.asr, baseUrl: campus.baseUrl, apiKey: '' };
  sharedConfig = config;
  serverAnswers = new ServerAnswers(fetchService);
  business = new BusinessSession(path.join(dataDirectory, 'device-credential'), state => {
    const { account } = business;
    if (account && state.interview && state.interview.interview_session_id !== recordedScene) {
      recordedScene = state.interview.interview_session_id;
      rememberRecord(account, records.begin(account, state.interview));
    }
    if (account && state.settlement && state.settlement.interview_session_id !== settledScene) {
      settledScene = state.settlement.interview_session_id;
      rememberRecord(account, records.finish(account, state.settlement));
    }
    if (!window || window.isDestroyed()) return;
    if (state.username) {
      window.webContents.send('business:state', state);
      return;
    }
    void releaseDraft();
    preferenceKey = undefined;
    config = sharedConfig;
    if (window.isContentProtected()) window.setContentProtection(false);
    if (window.getOpacity() !== 1) window.setOpacity(1);
    for (const controller of asrControllers) controller.abort();
    for (const controller of answerControllers.values()) controller.abort();
    window.webContents.reload();
  }, safeStorage, fetchService);
  protocol.handle('workbench', request => {
    const url = new URL(request.url);
    const file = url.pathname.slice(1) || 'index.html';
    if (url.hostname !== 'app' || !assets.has(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(__dirname, 'ui', file)).href);
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) => business.signedIn && contents === window?.webContents && ownPage(origin) && ['media', 'display-capture'].includes(permission));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed = business.signedIn && contents === window?.webContents && ownPage(details.requestingUrl);
    callback(allowed && (permission === 'display-capture' || (permission === 'media' && !details.mediaTypes?.includes('video'))));
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!business.signedIn || !request.userGesture || !ownPage(request.securityOrigin)) return callback(null);
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources.length) return callback(null);
      callback({ video: sources[0], audio: 'loopback' });
    } catch (error) { console.error('系统音频采集失败:', error.message); callback(null); }
  });
  handle('config:get', () => ({
    config: publicConfig(config), answerSkills: ANSWER_SKILLS, interviewLanguages: INTERVIEW_LANGUAGES,
    version: app.getVersion(), business: business.state(),
    windowPrivacy: window.isContentProtected(), supportContact: campus?.supportContact || '', update: updateStatus(),
  }));
  handle('window:privacy', async enabled => {
    if (typeof enabled !== 'boolean') throw new Error('窗口隐私设置无效');
    await savePersonalSettings(config, enabled);
    window.setContentProtection(enabled);
    return window.isContentProtected();
  });
  handle('skills:save', async input => {
    if (!input || typeof input.answerSkill !== 'string') throw new Error('请选择回答风格 Skill');
    const { answerSkill, systemPrompt, hotwords = config.asr.hotwords, autoAsk = config.practice.autoAsk } = input;
    const next = validateConfig({
      asr: { ...config.asr, hotwords },
      practice: { ...config.practice, answerSkill, systemPrompt, autoAsk },
    });
    await savePersonalSettings(next);
    return { ...config.practice, hotwords: config.asr.hotwords };
  });
  handle('business:restore', () => accountResult(() => business.restore(config.asr.baseUrl)), { beforeLogin: true });
  handle('business:register', credentials => accountResult(() => business.register(config.asr.baseUrl, credentials)), { beforeLogin: true });
  handle('business:login', credentials => accountResult(() => business.login(config.asr.baseUrl, credentials)), { beforeLogin: true });
  handle('business:logout', async () => {
    if (business.interview) throw new Error('请先结束本场面试');
    await releaseDraft();
    try { return await business.logout(); }
    catch (error) {
      preferenceKey = undefined;
      await accountResult(() => business.state());
      throw error;
    }
  });
  handle('business:balance', () => business.refreshBalance());
  handle('business:ledger', offset => business.ledger(offset));
  handle('business:start', () => business.start());
  handle('business:end', () => business.end());
  handle('diagnostics:export', async () => {
    const selected = await dialog.showSaveDialog(window, {
      defaultPath: 'InterviewMate-诊断.json', filters: [{ name: '诊断记录', extensions: ['json'] }],
    });
    if (selected.canceled) return false;
    await fs.writeFile(selected.filePath, JSON.stringify({ version: app.getVersion(), demo: demoMode, events: diagnostics }, null, 2));
    return true;
  });
  handle('update:install', async () => {
    if (installingUpdate || !update.available) return false;
    if (business.interview) throw new Error('请结束当前面试后安装更新');
    installingUpdate = true;
    let file;
    try {
      file = await downloadUpdate(update.available, path.join(dataDirectory, 'updates'), fetchService);
      const { response } = await dialog.showMessageBox(window, {
        type: 'info', message: '已校验更新包，安装 ' + update.available.version + '？',
        buttons: ['稍后', '安装'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return false;
      if (business.interview) throw new Error('请结束当前面试后安装更新');
      const failure = await shell.openPath(file);
      if (failure) throw new Error('无法启动更新安装程序');
      file = undefined;
      app.quit();
      return true;
    } finally {
      installingUpdate = false;
      if (file) await fs.rm(file, { force: true });
    }
  });
  handle('records:list', async () => {
    const { account } = business;
    const result = await records.list(account);
    return { ...result, warning: [result.warning, recordsWarnings.get(account)].filter(Boolean).join(' ') };
  });
  handle('records:get', id => records.get(business.account, id));
  handle('records:audio', ({ id, questionId }) => records.audio(business.account, id, questionId));
  handle('records:save-audio', async ({ id, questionId }) => {
    const wav = await records.audio(business.account, id, questionId);
    const selected = await dialog.showSaveDialog(window, { defaultPath: '面试录音.wav', filters: [{ name: 'WAV 音频', extensions: ['wav'] }] });
    if (selected.canceled) return false;
    await fs.writeFile(selected.filePath, wav);
    return true;
  });
  handle('records:export', async id => {
    const { account } = business;
    const selected = await dialog.showSaveDialog(window, {
      title: '导出整场面试', defaultPath: '面试记录.zip', filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    return selected.canceled ? null : records.export(account, id, selected.filePath);
  });
  handle('records:remove', async id => {
    const { account, interview } = business;
    if (interview?.interview_session_id === id) throw new Error('请先结束本场面试');
    await records.get(account, id);
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', message: '删除这场面试记录和录音？', buttons: ['取消', '删除'], defaultId: 0, cancelId: 0,
    });
    return response === 1 && records.remove(account, id);
  });
  handle('service:status', async () => {
    const provider = business.provider(config.asr);
    const fetchStatus = async url => {
      const response = await fetchService(url, { headers: headers(provider), redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`服务状态返回 HTTP ${response.status}`);
      return response.json();
    };
    const [asr, answer] = await Promise.allSettled([
      fetchStatus(provider.baseUrl.replace(/\/v1$/, '') + '/health'),
      fetchStatus(provider.baseUrl + '/answers/health'),
    ]);
    return {
      asr: asr.status === 'fulfilled' && asr.value?.status === 'ready' && asr.value.model === provider.model,
      answer: answer.status === 'fulfilled' && answer.value?.ready === true,
    };
  });
  handle('server-knowledge:list', async () => {
    const owner = currentLibrary();
    const result = await owner.list();
    if (library !== owner) throw new Error('账号已切换');
    return result;
  });
  handle('server-knowledge:toggle', enabled => currentLibrary().toggle(enabled));
  handle('server-knowledge:stage-delete', ({ documentId, filename }) => currentLibrary().removeDocument(documentId, filename));
  handle('server-knowledge:withdraw', id => currentLibrary().withdraw(id));
  handle('server-knowledge:submit', () => currentLibrary().submit());
  handle('server-knowledge:resolve', ({ action, batchId, retryCount }) =>
    currentLibrary().resolveFailure(action, batchId, retryCount));
  handle('server-knowledge:upload', async documentId => {
    const owner = currentLibrary();
    if (business.interview) throw new Error('面试期间不能修改资料');
    const { limits } = await owner.list();
    if (owner !== library) throw new Error('账号已切换');
    const selected = await dialog.showOpenDialog(window, {
      title: documentId ? '选择替换文件' : '添加个人资料',
      properties: documentId ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: [{ name: '知识库资料', extensions: limits.formats }],
    });
    if (selected.canceled) return [];
    if (owner !== library) throw new Error('账号已切换');
    return owner.addFiles(selected.filePaths, documentId);
  });
  handle('audio:transcribe', async input => {
    if (!input || !(input.pcm instanceof ArrayBuffer) || !input.pcm.byteLength || input.pcm.byteLength > MAX_AUDIO_BYTES || input.pcm.byteLength % 2) throw new Error('音频必须为不超过 5 分钟的 16 kHz 单声道 Int16 PCM');
    const provider = business.provider(config.asr, true);
    if (!hasServiceConfig(provider)) throw new Error(SERVICE_REQUIRED);
    if (!isRequestId(input.id)) throw new Error('无效的题目编号');
    const account = business.account;
    const pcm = Buffer.from(input.pcm);
    const controller = new AbortController(); asrControllers.add(controller);
    const start = performance.now();
    try {
      rememberRecord(account, records.updateQuestion(account, provider.interviewId, { id: input.id }, pcmToWav(pcm)));
      const result = await transcribeResult(provider, pcm, controller.signal, input.id, fetchService);
      const language = typeof result.language === 'string' ? result.language : undefined;
      rememberRecord(account, records.updateQuestion(account, provider.interviewId, {
        id: input.id, transcript: result.text, asrLanguage: language,
      }));
      return { text: result.text, language, requestId: result.request_id, elapsedMs: Math.round(performance.now() - start) };
    } finally { asrControllers.delete(controller); }
  });
  handle('answer:start', input => {
    if (!input || typeof input.question !== 'string' || !input.question.trim() || input.question.length > 20000) throw new Error('请输入 1–20000 字符的问题');
    const provider = business.provider(config.asr, true);
    if (!hasServiceConfig(provider)) throw new Error(SERVICE_REQUIRED);
    const { id, requestId } = input;
    if (!isRequestId(id) || (requestId !== undefined && !isRequestId(requestId))) throw new Error('无效的题目或转写编号');
    if (answerControllers.has(id)) throw new Error('此题正在回答');
    const { suffix, presentation } = answerLanguage(input.language, input.chinese);
    const context = answerSettings(suffix, presentation.chinese);
    const stream = presentation.chinese ? new BilingualStream() : null;
    const owner = library;
    const version = owner?.enabledVersion;
    const account = business.account;
    const question = input.question.trim();
    let answer = '', doneEvent, archived = false;
    const controller = new AbortController();
    const publishEvent = timedEvents(controller, id);
    const rememberAnswer = status => {
      if (archived) return;
      archived = true;
      if (stream) presentation.kinds = stream.kinds;
      rememberRecord(account, records.updateQuestion(account, provider.interviewId, {
        id, text: question, answer, status, presentation,
      }));
    };
    controller.signal.addEventListener('abort', () => rememberAnswer('cancelled'), { once: true });
    answerControllers.set(id, controller);
    serverAnswers.answer(provider, context, question, event => {
      if (controller.signal.aborted) return;
      if (event.type === 'knowledge' && version && library === owner &&
          ['knowledge_changed', 'knowledge_not_ready'].includes(event.reason)) {
        void owner.run(async () => {
          if (owner.enabledVersion === version) await owner.disable();
        }).catch(error => logRequest('knowledge:version', 'failed', { code: error.name }));
      }
      if (event.type === 'done') { doneEvent = event; return; }
      if (event.type === 'delta') {
        if (stream) {
          stream.push(event.delta, (delta, lineKind) => {
            answer += delta;
            publishEvent({ ...event, delta, lineKind });
          });
          return;
        }
        answer += event.delta;
      }
      publishEvent(event);
    }, controller.signal,
      { question_id: id, request_id: requestId }, version)
      .then(() => { rememberAnswer('done'); publishEvent(doneEvent); })
      .catch(error => {
        const type = controller.signal.aborted ? 'cancelled' : 'error';
        rememberAnswer(type);
        if (type === 'cancelled') emit({ id, type, message: '已停止生成' });
        else publishEvent({
          type, message: serviceErrorMessage(error), code: error.code ?? error.name,
          transportCode: error.cause?.cause?.code ?? error.cause?.code,
        });
      })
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
    title: demoMode ? 'InterviewMate · 本机 HTTPS 演示' : 'InterviewMate · 面试助理',
    backgroundColor: '#faf9f5', show: false,
    ...(platform() === 'win32' && {
      icon: path.join(__dirname, 'assets', 'interviewmate.ico'),
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#4e4235', height: 28 },
    }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.shift || input.meta) return;
    if (input.key !== 'ArrowUp' && input.key !== 'ArrowDown') return;
    event.preventDefault();
    const opacityPercent = Math.round(window.getOpacity() * 100);
    const step = input.key === 'ArrowUp' ? -10 : 10;
    const opacity = Math.max(20, Math.min(100, opacityPercent + step)) / 100;
    window.setOpacity(opacity);
    if (business.account) preferences.save(accountKey(business.account, demoMode), { windowOpacity: opacity })
      .catch(() => logRequest('window:opacity', 'failed'));
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('render-process-gone', (_event, details) => console.error('页面进程退出:', details.reason));
  window.once('ready-to-show', () => window.show());
  window.on('close', event => {
    if (!library || !primaryInstance) return;
    event.preventDefault();
    const closing = window;
    void releaseDraft().finally(() => { if (!closing.isDestroyed()) closing.close(); });
  });
  window.on('closed', () => {
    for (const c of asrControllers) c.abort();
    for (const controller of answerControllers.values()) controller.abort();
    window = undefined;
  });
  await window.loadURL('workbench://app/index.html' + (demoMode ? '?local-https-demo' : ''));
  void refreshUpdate(campus);
  console.log(demoMode ? '本机 HTTPS 演示已就绪。' : '面试助理已启动。');
}).catch(error => { console.error(error.message); dialog.showErrorBox('面试助理启动失败', error.message); app.quit(); });
app.on('window-all-closed', () => { void records.drain().then(() => app.quit()); });
