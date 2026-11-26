const $ = id => document.getElementById(id);
let config, capture, captureSource, captureBusy = false, stopping = false;
let longAudioMode = false;
let frameCount = 0, byteCount = 0, segmentCount = 0, lastFrameAt, intervals = [];
let transcriptionQueue = Promise.resolve(), pendingTranscriptions = 0, questionQueue = [], answering = false, currentAnswer;
let toastTimer;
let business = {}, businessBusy = false;
let answerSkills = [], customSystemPrompt = '';
const automaticAnswers = new Map();

function updateStopButton() { $('stop-answer').disabled = !answering && !automaticAnswers.size; }

function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
function showView(name) {
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== name;
  for (const button of document.querySelectorAll('[data-view]')) button.classList.toggle('active', button.dataset.view === name);
}
function renderSkillPreview() {
  const selected = document.querySelector('input[name="answer-skill"]:checked').value;
  const skill = answerSkills.find(item => item.id === selected);
  const custom = selected === 'custom';
  $('skill-preview-title').textContent = skill.name;
  $('skill-description').textContent = skill.description;
  $('system-prompt').readOnly = !custom;
  $('system-prompt').value = custom ? customSystemPrompt : skill.prompt;
  $('customize-skill').hidden = custom;
  $('skill-help').textContent = custom ? '写下你希望 AI 如何回答。应用后会保存到本机。' : '内置规则可直接使用，也可以复制为自定义版本修改。';
  const dirty = selected !== config.practice.answerSkill || (custom && customSystemPrompt !== config.practice.systemPrompt);
  $('skills-result').textContent = dirty ? '预览中，应用后生效' : '当前正在使用此风格';
}
function updateAnswerStyle(practice) {
  config.practice.answerSkill = practice.answerSkill;
  config.practice.systemPrompt = practice.systemPrompt;
  customSystemPrompt = practice.systemPrompt;
  const active = answerSkills.find(skill => skill.id === practice.answerSkill);
  $('active-skill').textContent = `当前使用：${active.name}`;
  $('workspace-skill').textContent = active.name;
  for (const skill of answerSkills) {
    $(`skill-${skill.id}`).checked = skill.id === active.id;
    $(`skill-current-${skill.id}`).hidden = skill.id !== active.id;
  }
  renderSkillPreview();
}
function buildSkillOptions() {
  for (const skill of answerSkills) {
    const card = document.createElement('label'); card.className = 'skill-card';
    const input = document.createElement('input'); input.type = 'radio'; input.name = 'answer-skill'; input.id = `skill-${skill.id}`; input.value = skill.id;
    input.onchange = renderSkillPreview;
    const mark = document.createElement('span'); mark.className = 'skill-card-mark'; mark.textContent = skill.mark; mark.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span'); name.className = 'skill-card-name'; name.textContent = skill.name;
    const description = document.createElement('span'); description.className = 'skill-card-description'; description.textContent = skill.description;
    const footer = document.createElement('span'); footer.className = 'skill-card-footer';
    const label = document.createElement('span'); label.textContent = skill.label;
    const current = document.createElement('span'); current.id = `skill-current-${skill.id}`; current.className = 'skill-current'; current.textContent = '· 使用中'; current.hidden = true;
    footer.append(label, current); card.append(input, mark, name, description, footer); $('skill-options').append(card);
  }
}
function readyForRequests() {
  return business.username ? Boolean(business.interview) : Boolean(config?.asr.ready);
}
function reportServiceStatus() {
  const { asr } = config;
  $('asr-status').textContent = business.username ? '已登录' : asr.ready ? '已配置' : '待登录';
  $('asr-dot').classList.toggle('connected', Boolean(business.username || asr.ready));
  $('connection-note').textContent = business.username || asr.ready ? '转写模型 ' + asr.model : '请登录校内账号';
}
function durationText(seconds) {
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + ' 分 ' : '') + (seconds % 60) + ' 秒';
}
function showBusiness(value) {
  const hadInterview = business.interview;
  business = value || {};
  const { username, balance, interview, settlement, notice } = business;
  const signedIn = Boolean(username);
  $('campus-form').hidden = signedIn;
  $('campus-signed-in').hidden = !signedIn;
  $('campus-account').textContent = signedIn ? '账号与余额' : '登录校内账号';
  $('interview-start').hidden = !signedIn || Boolean(interview);
  $('interview-end').hidden = !interview;
  for (const id of ['campus-login', 'campus-register', 'campus-refresh', 'interview-start', 'interview-end']) {
    $(id).disabled = businessBusy;
  }
  $('campus-logout').disabled = businessBusy || Boolean(interview);
  $('campus-user').textContent = username || '';
  $('campus-balance').textContent = balance
    ? '赠送 ' + durationText(balance.gift_seconds) + ' · 付费 ' + durationText(balance.paid_seconds)
    : '余额待刷新';
  const charged = settlement ? '本场扣时 ' + durationText(settlement.charged_seconds) : '';
  $('campus-settlement').textContent = charged;
  $('campus-settlement').hidden = !settlement;
  const total = balance ? '余额 ' + durationText(balance.gift_seconds + balance.paid_seconds) : '';
  $('campus-status').textContent = signedIn
    ? [username, interview ? '面试进行中' : charged, total, notice].filter(Boolean).join(' · ')
    : '未登录';
  if (!captureBusy) $('capture-label').textContent = signedIn ? '开始录音' : '开始面试';
  if (hadInterview && !interview && captureSource !== 'selftest') void stopCapture('interview-ended');
  if (config) reportServiceStatus();
}
async function businessAction(action) {
  if (businessBusy) return false;
  businessBusy = true;
  showBusiness(business);
  try {
    showBusiness(await action());
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  } finally {
    businessBusy = false;
    showBusiness(business);
  }
}
async function loginAccount(method) {
  if (!$('campus-form').reportValidity()) return;
  const credentials = { username: $('campus-username').value, password: $('campus-password').value };
  if (await businessAction(() => window.workbench[method](credentials))) {
    $('campus-password').value = '';
    showView('workspace');
  }
}
function updateConfig(value) {
  config = value;
  const { asr } = config;
  reportServiceStatus();
  $('asr-url').value = asr.baseUrl;
  $('asr-model').value = asr.model;
  const keyInput = $('asr-key');
  keyInput.value = '';
  keyInput.placeholder = asr.hasKey ? '●●●●●●●●  已保存' : '填写管理员提供的密钥';
  keyInput.dataset.keySaved = String(asr.hasKey);
  keyInput.title = '服务地址相同时，留空保存会保留密钥。更换地址后请填写对应的密钥。';
  $('silence').value = config.practice.silenceMs; $('threshold').value = config.practice.threshold;
  $('asr-hotwords').value = asr.hotwords;
  $('auto-ask').checked = config.practice.autoAsk;
  updateAnswerStyle(config.practice);

  const transcriptHint = $('transcript-empty')?.querySelector('p');
  if (transcriptHint) transcriptHint.textContent = asr.ready ? '选择音源后点击“开始面试”，或导入 WAV 音频。' : '接入服务后开始识别，也可以先运行本地音频自检。';
  const answerHint = $('answer-empty')?.querySelector('p');
  if (answerHint) answerHint.textContent = asr.ready ? '开启「识别后自动提问」，或识别后在左侧点击「用这句提问」。' : '在“接口与设置”中配置服务，识别语音后即可生成回答。';
}
function queueStatus() {
  const waitingAnswers = questionQueue.length + [...automaticAnswers.values()].filter(card => card.waiting).length;
  $('queue-status').textContent = pendingTranscriptions || waitingAnswers
    ? `等待识别 ${pendingTranscriptions} 段 · 等待回答 ${waitingAnswers} 条` : '没有等待中的任务';
}
function onFrame(rms, bytes) {
  frameCount++; byteCount += bytes;
  const now = performance.now();
  if (lastFrameAt !== undefined) { intervals.push(now - lastFrameAt); if (intervals.length > 100) intervals.shift(); }
  lastFrameAt = now;
  $('meter-fill').style.width = `${Math.min(100, rms * 600)}%`;
  if (longAudioMode) $('capture-state').textContent = `整段收集中 · ${(capture.segmenter.frames.length / 10).toFixed(1)} / 300 秒`;
  const mean = intervals.length ? Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length) : '—';
  $('diagnostic-summary').textContent = `${captureSource === 'selftest' ? '本地自检' : '采音'} · ${frameCount} 帧 · ${(byteCount / 1024).toFixed(1)} KB · 帧到达间隔约 ${mean} ms`;
}
function transcriptCard(source, bytes) {
  $('transcript-empty')?.remove(); segmentCount++; $('segment-count').textContent = segmentCount;
  const item = document.createElement('article'); item.className = 'transcript-item';
  const heading = document.createElement('div'); heading.className = 'item-meta';
  const label = source === 'selftest' ? '自检音频' : source === 'file' ? '音频文件' : source === 'system' ? '系统声音' : '麦克风';
  heading.textContent = `${label} · ${(bytes / 32000).toFixed(1)} 秒`;
  const text = document.createElement('p'); const status = document.createElement('span'); status.className = 'item-status';
  item.append(heading, text, status); $('segments').prepend(item);
  return { item, text, status };
}
function showTranscription({ item, text, status }, result, id) {
  text.textContent = result.text || '这一段没有识别到文字';
  status.textContent = `识别完成 · 提交后 ${result.elapsedMs} ms`;
  if (result.text.trim()) {
    const ask = document.createElement('button'); ask.className = 'text-button'; ask.textContent = '用这句提问';
    ask.onclick = () => enqueueQuestion(result.text, result.requestId, id); item.append(ask);
  }
}
function openAutomaticAnswer(id) {
  const card = createAnswerCard('正在识别问题…', id);
  card.status.textContent = '等待语音识别';
  automaticAnswers.set(id, card);
  updateStopButton();
}
function startAutomaticAnswer(id, result) {
  const card = automaticAnswers.get(id);
  if (!card) return;
  if (!result.text.trim()) {
    finishCard(id, { type: 'done', skipped: true });
    return;
  }
  card.title.textContent = result.text;
  card.status.textContent = '已识别 · 正在提交回答';
  window.workbench.ask(result.text, { id, requestId: result.requestId })
    .catch(error => finishCard(id, { type: 'error', message: error.message }));
}
function newSegment(pcm, source = captureSource) {
  const card = transcriptCard(source, pcm.byteLength);
  const { item, text, status } = card;
  if (source === 'selftest' || !readyForRequests()) {
    text.textContent = source === 'selftest' ? '本地分帧与断句自检片段' : '已采集到音频片段';
    status.textContent = source === 'selftest' ? '仅本地处理，未发送接口' : '语音识别未接入，片段未上传';
    return;
  }
  text.textContent = '等待识别…'; pendingTranscriptions++; queueStatus();
  transcriptionQueue = transcriptionQueue.then(async () => {
    status.textContent = '正在请求语音识别';
    const automatic = $('auto-ask').checked;
    const id = crypto.randomUUID();
    if (automatic) openAutomaticAnswer(id);
    try {
      const result = await window.workbench.transcribe(pcm, { id });
      showTranscription(card, result, id);
      startAutomaticAnswer(id, result);
    } catch (error) {
      text.textContent = '识别未完成'; status.textContent = error.message; item.classList.add('failed');
      finishCard(id, { type: 'error', message: error.message });
    }
    finally { pendingTranscriptions--; queueStatus(); }
  });
}
function updateAudioMode() {
  $('long-audio').setAttribute('aria-pressed', String(longAudioMode));
  $('segmentation-mode').textContent = longAudioMode ? '再次点击按钮，提交整段 · 最长 5 分钟' : '按停顿分句';
  if (captureBusy) $('capture-state').textContent = longAudioMode ? '整段收集中…' : captureSource === 'selftest' ? '自检中 · 不联网' : captureSource === 'system' ? '正在采集系统声音' : '正在采集麦克风';
}
async function stopCapture(reason) {
  if (!capture || stopping) return;
  stopping = true;
  $('long-audio').disabled = true;
  try { await capture.stop({ flush: reason !== 'interview-ended' }); }
  catch (error) { toast(error.message); }
  finally {
    capture = undefined; captureBusy = false; stopping = false;
    longAudioMode = false; updateAudioMode(); $('long-audio').disabled = false;
    $('capture-label').textContent = business.username ? '开始录音' : '开始面试'; $('capture').classList.remove('recording');
    $('capture-state').textContent = captureSource === 'selftest' ? '自检完成' : '已停止';
    $('self-test').disabled = false; $('source').disabled = false; $('meter-fill').style.width = '0%';
    $('capture').disabled = false;
    if (reason === 'long-audio-limit') toast('长音频已达到 5 分钟，已停止采音并整段提交。');
  }
}
async function startCapture(source) {
  if (captureBusy) return;
  if (business.username && !business.interview && source !== 'selftest') { toast('请先开始面试'); return; }
  captureBusy = true; captureSource = source; frameCount = 0; byteCount = 0; lastFrameAt = undefined; intervals = [];
  $('source').disabled = true; $('self-test').disabled = true; $('capture').disabled = true; $('long-audio').disabled = true;
  $('capture-state').textContent = source === 'selftest' ? '正在进行本地自检…' : '正在打开音源…';
  capture = new window.AudioCapture(config.practice, onFrame, newSegment, stopCapture);
  capture.segmenter.setLongAudioMode(longAudioMode);
  try {
    if (source === 'selftest') await capture.selfTest(); else await capture.start(source);
    $('capture').disabled = false; $('capture-label').textContent = '停止采音'; $('capture').classList.add('recording');
    $('capture-state').textContent = source === 'selftest' ? '自检中 · 不联网' : source === 'system' ? '正在采集系统声音' : '正在采集麦克风';
    updateAudioMode(); $('long-audio').disabled = false;
  } catch (error) { await stopCapture(); $('capture-state').textContent = '音源打开失败'; toast(error.message); }
}
function enqueueQuestion(question, requestId, id) {
  if (!readyForRequests()) { toast('请先登录并开始面试'); return; }
  questionQueue.push({ question, requestId, id }); queueStatus(); runNextQuestion();
}
async function runNextQuestion() {
  if (answering || !questionQueue.length) return;
  answering = true;
  const { question, requestId, id } = questionQueue.shift();
  queueStatus();
  currentAnswer = createAnswerCard(question, id);
  updateStopButton();
  try { await window.workbench.ask(question, { id, requestId }); }
  catch (error) { finishCard(id, { type: 'error', message: error.message }); }
}
function createAnswerCard(question, id) {
  $('answer-empty')?.remove();
  const article = document.createElement('article'); article.className = 'answer-item';
  const tag = document.createElement('span'); tag.className = 'answer-tag'; tag.textContent = `服务端 · ${answerSkills.find(skill => skill.id === config.practice.answerSkill).name}`;
  const title = document.createElement('h3'); title.textContent = question;
  const body = document.createElement('div'); body.className = 'answer-body'; body.textContent = '等待模型返回…';
  const status = document.createElement('div'); status.className = 'answer-meta'; status.textContent = '已提交问题';
  const cancel = document.createElement('button');
  cancel.className = 'text-button'; cancel.textContent = '停止此题';
  cancel.onclick = () => {
    window.workbench.stopAnswer(id).catch(error => toast(error.message));
    finishCard(id, { type: 'cancelled', message: '已停止生成' });
  };
  article.append(tag, title, body, status, cancel); $('answers').prepend(article);
  return { id, article, tag, title, body, status, cancel, content: '' };
}
function completeCard(card, event) {
  card.cancel.remove();
  if (event.type === 'done') {
    card.status.textContent = event.skipped ? '未识别到问题，已跳过回答' : `已完成 · 回答请求→首字 ${event.firstMs ?? '—'} ms · 回答耗时 ${event.totalMs} ms`;
    if (!card.content) card.body.textContent = event.skipped ? '这一段没有识别到文字' : '模型完成请求，但没有返回文字内容';
  } else {
    card.status.textContent = event.message;
    card.article.classList.toggle('failed', event.type === 'error');
    if (!card.content) card.body.textContent = event.type === 'cancelled' ? '本次回答已停止' : '没有取得回答';
  }
}
function finishCard(id, event) {
  if (currentAnswer?.id === id) {
    completeCard(currentAnswer, event);
    currentAnswer = undefined;
    answering = false;
    runNextQuestion();
  } else {
    const card = automaticAnswers.get(id);
    if (!card) return;
    completeCard(card, event);
    automaticAnswers.delete(id);
  }
  updateStopButton();
  queueStatus();
}
window.workbench.onAnswer(event => {
  const card = currentAnswer?.id === event.id ? currentAnswer : automaticAnswers.get(event.id);
  if (!card) return;
  if (event.type === 'knowledge') {
    window.KnowledgeUI.showSources(card.article, event);
  } else if (event.type === 'queued' || event.type === 'start') {
    card.waiting = event.type === 'queued'; queueStatus();
    card.title.textContent = event.question;
    card.status.textContent = event.type === 'queued' ? '已识别，等待服务端回答' : '正在请求回答模型';
    if (event.model) card.tag.textContent = `${event.model} · ${event.styleName}`;
  } else if (event.type === 'delta') {
    card.content += event.delta; card.body.textContent = card.content;
    card.status.textContent = `生成中 · 首字 ${event.firstMs} ms`;
  } else if (['done', 'error', 'cancelled'].includes(event.type)) {
    finishCard(event.id, event);
  }
});

for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => {
  showView(button.dataset.view);
  if (button.dataset.view === 'knowledge') window.KnowledgeUI.refreshServerDocuments();
};
const sidebarToggle = $('sidebar-toggle');
sidebarToggle.onclick = () => {
  const collapsed = document.body.classList.toggle('sidebar-collapsed');
  const label = collapsed ? '展开左侧导航' : '收起左侧导航';
  sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.title = label;
};
const workspaceOverview = $('workspace-overview');
const overviewToggle = $('workspace-overview-toggle');
overviewToggle.onclick = () => {
  workspaceOverview.hidden = !workspaceOverview.hidden;
  overviewToggle.setAttribute('aria-expanded', String(!workspaceOverview.hidden));
  overviewToggle.textContent = workspaceOverview.hidden ? '展开顶部' : '收起顶部';
};
const privacyToggle = $('window-privacy');
privacyToggle.onchange = async () => {
  const enabled = privacyToggle.checked;
  privacyToggle.disabled = true;
  try { privacyToggle.checked = await window.workbench.setWindowPrivacy(enabled); }
  catch (error) { privacyToggle.checked = !enabled; toast(`窗口隐私切换失败：${error.message}`); }
  finally { privacyToggle.disabled = false; }
};
$('campus-account').onclick = () => showView('entitlements');
$('campus-form').onsubmit = event => { event.preventDefault(); void loginAccount('loginAccount'); };
$('campus-register').onclick = () => loginAccount('registerAccount');
$('campus-logout').onclick = () => businessAction(() => window.workbench.logoutAccount());
$('campus-refresh').onclick = () => businessAction(() => window.workbench.refreshBalance());
$('interview-start').onclick = () => businessAction(() => window.workbench.startInterview());
$('interview-end').onclick = () => businessAction(async () => {
  if (captureSource !== 'selftest') await stopCapture('interview-ended');
  return window.workbench.endInterview();
});
window.workbench.onBusinessState(showBusiness);
$('capture').onclick = () => capture ? stopCapture() : startCapture($('source').value);
$('long-audio').onclick = () => {
  longAudioMode = !longAudioMode;
  capture?.segmenter.setLongAudioMode(longAudioMode);
  updateAudioMode();
};
$('self-test').onclick = () => startCapture('selftest');
$('import-audio').onclick = () => {
  if (captureBusy) { toast('请先停止当前采音，再导入音频'); return; }
  if (!readyForRequests()) { toast('请先登录并开始面试'); return; }
  $('audio-file').click();
};
$('audio-file').onchange = async event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file) return;
  let context;
  $('import-audio').disabled = true;
  try {
    if (file.size > 12 * 1024 * 1024) throw new Error('WAV 文件不能超过 12 MB');
    context = new AudioContext({ sampleRate: 16000 });
    if (context.sampleRate !== 16000) throw new Error('当前设备无法建立 16 kHz 音频上下文');
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    if (!audio.length || audio.duration > 30) throw new Error('请导入 30 秒内的有效 WAV 音频');
    const mono = new Float32Array(audio.length);
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const samples = audio.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) mono[i] += samples[i] / audio.numberOfChannels;
    }
    const pcm = new Int16Array(mono.length);
    for (let i = 0; i < mono.length; i++) {
      const sample = Math.max(-1, Math.min(1, mono[i]));
      pcm[i] = Math.round(sample * (sample < 0 ? 32768 : 32767));
    }
    newSegment(pcm.buffer, 'file');
  } catch (error) { toast(`音频导入失败：${error.message}`); }
  finally { if (context) await context.close(); $('import-audio').disabled = false; }
};
$('auto-ask').onchange = () => { config.practice.autoAsk = $('auto-ask').checked; };
$('stop-answer').onclick = () => {
  questionQueue = [];
  window.workbench.stopAnswer().catch(error => toast(error.message));
  const stopped = { type: 'cancelled', message: '已停止生成' };
  if (currentAnswer) finishCard(currentAnswer.id, stopped);
  for (const id of automaticAnswers.keys()) finishCard(id, stopped);
};
$('settings-form').onsubmit = async event => {
  event.preventDefault();
  if (captureBusy || answering || automaticAnswers.size || pendingTranscriptions) { toast('请先停止采音并等待当前请求结束，再保存设置'); return; }
  const input = {
    asr: { baseUrl: $('asr-url').value, model: $('asr-model').value, apiKey: $('asr-key').value, hotwords: $('asr-hotwords').value },
    practice: { ...config.practice, silenceMs: Number($('silence').value), threshold: Number($('threshold').value), autoAsk: $('auto-ask').checked },
  };
  try { updateConfig(await window.workbench.saveConfig(input)); $('settings-result').textContent = '已保存到本机'; toast('设置已保存'); }
  catch (error) { $('settings-result').textContent = error.message; toast(error.message); }
};
$('reset-settings').onclick = async () => {
  if (captureBusy || answering || automaticAnswers.size || pendingTranscriptions) { toast('请先停止采音并等待当前请求结束'); return; }
  try { updateConfig(await window.workbench.resetConfig()); $('settings-result').textContent = '已恢复默认设置，个人密钥已清空'; }
  catch (error) { toast(error.message); }
};
$('system-prompt').oninput = () => {
  customSystemPrompt = $('system-prompt').value;
  $('skills-result').textContent = '尚未应用';
};
$('customize-skill').onclick = () => {
  customSystemPrompt = $('system-prompt').value;
  $('skill-custom').checked = true;
  renderSkillPreview();
  $('system-prompt').focus();
};
$('skills-form').onsubmit = async event => {
  event.preventDefault();
  const button = $('skills-form').querySelector('button[type="submit"]'); button.disabled = true;
  try {
    const practice = await window.workbench.saveAnswerSkill({ answerSkill: document.querySelector('input[name="answer-skill"]:checked').value, systemPrompt: customSystemPrompt });
    updateAnswerStyle(practice);
    toast('回答风格已应用，将用于后续问题');
  } catch (error) { $('skills-result').textContent = error.message; toast(error.message); }
  finally { button.disabled = false; }
};
window.workbench.getConfig().then(result => {
  answerSkills = result.answerSkills;
  buildSkillOptions(); updateConfig(result.config); showBusiness(result.business);
  window.KnowledgeUI.init(result.knowledge, result.config.practice.serverKnowledge);
  $('config-path').textContent = result.configFile;
  $('version').textContent = `v${result.version}`;
  privacyToggle.checked = result.windowPrivacy;
  privacyToggle.disabled = false;
})
  .catch(error => toast(`配置加载失败：${error.message}`));
