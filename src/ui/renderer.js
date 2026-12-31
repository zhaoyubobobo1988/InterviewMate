const $ = id => document.getElementById(id);
const standalone = window.location?.search === '?standalone';
let cloudEnabled = false;
let activeService;
let codexEnabled = false;
const CODEX_AUTO_GAP_MS = 3000;
const SAME_TURN_MS = 8000;
let codexReadyAt = 0, questionTimer;
let conversationId;
let conversationOptOut = false;
let autoAskRevision = 0;
let automaticTurn;
let interviewMode = 'dual-auto';
let devReload = false;
if (standalone) {
  document.title = 'InterviewMate · 本机版';
  $('sidebar').classList.add('standalone');
  $('campus-access').hidden = true;
  for (const item of document.querySelectorAll('[data-view="entitlements"], .kb-home')) item.hidden = true;
  $('workspace-service-label').textContent = '本机识别 · Qwen3-ASR 0.6B';
  $('source-field').hidden = true;
  $('interview-mode').hidden = false;
  $('turn-detector').value = 'smart';
  $('contact-line').hidden = $('update-status').hidden = true;
  $('capture-help').textContent = '全自动双路持续转写系统声音和麦克风，勾选自动回答后只回答面试官的问题。暂停采音可切换到 G 手动模式。建议戴耳机避免串音。';
  $('long-audio').disabled = true;
  $('long-audio').setAttribute('aria-keyshortcuts', 'G');
  $('long-audio-key').hidden = false;
  $('cloud-action').hidden = $('cloud-form').hidden = false;
  $('conversation-tools').hidden = false;
  $('transcript-label').textContent = '本场对话';
  $('segments').setAttribute('aria-label', '本场对话');
  $('answers-label').textContent = 'AI 参考回答';
  $('interview-history').classList.add('local-history');
  $('history-meta').hidden = $('history-tabs').hidden = false;
  $('history-export').textContent = '完整备份 ZIP';
  $('history-export').title = '包含文字记录、AI 参考回答、录音和已保存的复盘';
  window.workbench.onModelProgress(({ phase, percent }) => {
    if (!$('model-file').disabled) return;
    $('model-status').textContent = phase + (percent == null ? '…' : ' · ' + percent + '%');
    $('model-progress').hidden = false;
    if (percent == null) $('model-progress').removeAttribute('value');
    else $('model-progress').value = percent;
    $('model-cancel').hidden = percent == null;
  });
  $('model-file').onclick = () => installSpeechModel('file');
  $('model-download').onclick = () => installSpeechModel('download');
  $('model-cancel').onclick = () => window.workbench.cancelModel().catch(error => toast(error.message));
  $('hotwords-help').textContent = '用换行或逗号分隔，最多 100 个，合计不超过 256 个 UTF-8 字节。只保留本场需要的术语。';
}
if (window.location?.search === '?local-https-demo') {
  document.title = 'InterviewMate · 本机 HTTPS 演示';
  document.querySelector('#campus-access .brand strong').textContent = document.title;
  $('workspace-service-label').textContent = '本机 HTTPS 演示';
}
let config, capture, captureSource, captureBusy = false, stopping = false, audioCheck;
let captureInputs = [];
let preparingTurn = false, turnReady = false;
let longAudioMode = false;
let frameCount = 0, byteCount = 0, segmentCount = 0, lastFrameAt, intervals = [];
const transcriptionQueues = new Map();
let pendingTranscriptions = 0, questionQueue = [], answering = false, currentAnswer;
let toastTimer;
let business = {}, businessBusy = false;
let registering = false;
let workspaceCheck = 0, workspaceServices, quotaRefresh;
const QUOTA_REFRESH_INTERVAL_MS = 15000;
const LEDGER_PAGE_SIZE = 50;
let ledgerRequest = 0, ledgerOffset = 0;
let quotaUsageCheck = 0, quotaUsage = {};
let answerSkills = [], customSystemPrompt = '';
let interviewLanguages = [], interviewLanguage = 'zh';
const automaticAnswers = new Map();
const answerCards = new Map();
const emptyTranscript = $('transcript-empty'), emptyAnswers = $('answer-empty');
let selectedAnswer;
const historyAudio = $('history-audio');
let historySession, historyRecord, historyQuestion, historyAudioUrl, historyAudioRequest = 0, historyRequest = 0;

function chooseLanguage(code) {
  if (code !== interviewLanguage) $('show-chinese').checked = code !== 'zh';
  interviewLanguage = code;
  $('chinese-option').hidden = code === 'zh';
  for (const button of $('language-options').children) {
    const selected = button.dataset.language === code;
    button.setAttribute('aria-pressed', String(selected));
    if (selected) $('language-name').textContent = button.textContent;
  }
}

function buildLanguageOptions(languages) {
  interviewLanguages = languages;
  for (const language of languages) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.language = language.code;
    button.textContent = language.name;
    button.title = language.english;
    button.onclick = () => {
      chooseLanguage(language.code);
      $('language-picker').hidePopover();
      $('interview-language').focus();
    };
    $('language-options').append(button);
  }
  chooseLanguage('zh');
}

function questionOptions() {
  const options = interviewLanguage === 'zh' ? {} : { language: interviewLanguage, chinese: $('show-chinese').checked };
  if (standalone && window.MaterialsUI.activeId) options.materialsId = window.MaterialsUI.activeId;
  if (standalone && window.MaterialsUI.native) options.nativeSession = true;
  if (conversationId) options.conversationId = conversationId;
  return options;
}

function languageLabel(code, chinese) {
  const name = interviewLanguages.find(item => item.code === code)?.name || code;
  return name + (chinese ? ' · 中文对照' : '');
}

function updateStopButton() { $('stop-answer').disabled = !answering && !automaticAnswers.size && !questionQueue.length; }

function toast(message) { $('toast').textContent = message; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
function showView(name) {
  if (standalone && business.interview && name === 'interview-history') return false;
  if (!standalone && !business.username) name = 'campus-access';
  if (name !== 'settings') audioCheck?.abort();
  $('sidebar-quota-popover').hidePopover();
  if (name !== 'interview-history' && historyRecord) clearHistoryAudio();
  const onLogin = name === 'campus-access';
  $('campus-access').hidden = !onLogin;
  $('sidebar').hidden = onLogin;
  $('workbench-main').hidden = onLogin;
  const target = standalone && name === 'knowledge' ? 'local-knowledge' : name;
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== target;
  for (const button of document.querySelectorAll('[data-view]')) button.classList.toggle('active', button.dataset.view === name);
  if (devReload && !onLogin) window.sessionStorage.setItem('sidebar-view', name);
  return !onLogin;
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
  $('skill-help').textContent = custom ? '写下你希望 AI 如何回答。' : '复制一份规则后可以编辑。';
  const dirty = selected !== config.practice.answerSkill || (custom && customSystemPrompt !== config.practice.systemPrompt)
    || $('asr-hotwords').value !== config.asr.hotwords;
  $('skills-result').textContent = dirty ? '有未保存的更改' : '';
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
async function installSpeechModel(source) {
  $('model-file').disabled = $('model-download').disabled = true;
  $('model-status').textContent = source === 'file' ? '请选择官方压缩包…' : '正在连接…';
  try {
    if (await window.workbench.installModel(source)) {
      await refreshWorkspaceServices();
      if (workspaceServices?.asr) toast('本机语音识别已就绪');
    } else $('model-status').textContent = '已取消安装';
  } catch (error) {
    $('model-status').textContent = error.message;
  } finally {
    $('model-progress').hidden = $('model-cancel').hidden = true;
    $('model-file').disabled = $('model-download').disabled = false;
  }
}
function requestBlockReason() {
  if (standalone) return business.interview ? '' : '请先开始本机面试';
  if (business.balanceRefreshFailed) return '正在重连';
  if (!business.username || !business.interview) return '请先登录并开始面试';
  return business.endPending ? '正在确认本场结算' : '';
}
function durationText(seconds) {
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + ' 分 ' : '') + (seconds % 60) + ' 秒';
}
function showSidebarAccount(username, balance, remaining) {
  $('sidebar-account').hidden = !username;
  $('sidebar-username').textContent = username || '';
  $('sidebar-avatar').textContent = Array.from(username || '')[0]?.toUpperCase() || '';
  const ring = $('sidebar-quota');
  const { usedSeconds, failed } = quotaUsage;
  const usageKnown = remaining !== null && usedSeconds !== undefined;
  const totalSeconds = usageKnown ? remaining + usedSeconds : 0;
  ring.style.setProperty('--remaining-share', (totalSeconds ? 100 * remaining / totalSeconds : 0) + '%');
  ring.setAttribute('data-status', usageKnown ? 'ready' : 'unknown');
  const total = remaining === null ? '—' : durationText(remaining);
  $('quota-popover-total').textContent = total;
  $('quota-popover-gift').textContent = remaining === null ? '—' : durationText(balance.gift_seconds);
  $('quota-popover-paid').textContent = remaining === null ? '—' : durationText(balance.paid_seconds);
  $('quota-popover-used').textContent = failed ? '暂时无法读取' : usedSeconds === undefined ? '—' : durationText(usedSeconds);
  const duration = remaining === null ? '可用时长待刷新' : '可用时长 ' + total;
  const label = username ? `${username}，${duration}。查看额度概览` : '';
  $('sidebar-quota-trigger').setAttribute('aria-label', label);
}
function showWorkspaceStatus() {
  const { username, balance, balanceRefreshFailed, interview, notice, endPending } = business;
  const remaining = balance && !balanceRefreshFailed ? balance.gift_seconds + balance.paid_seconds : null;
  showSidebarAccount(username, balance, remaining);
  const unavailable = workspaceServices ? [
    !workspaceServices.asr && '语音转写', !workspaceServices.answer && 'AI 回答',
  ].filter(Boolean) : [];
  const healthy = standalone ? workspaceServices?.asr : Boolean(!balanceRefreshFailed && workspaceServices && !unavailable.length);
  $('model-setup').hidden = !workspaceServices?.needsModel;
  $('asr-status').textContent = standalone ? (!workspaceServices ? '加载中…' : healthy ? '就绪' : '不可用')
    : !username ? '待登录' : balanceRefreshFailed ? '授权待验证' : !workspaceServices ? '正在检查…' : healthy ? '正常' : '异常';
  $('asr-dot').classList.toggle('connected', Boolean((standalone || username) && healthy));
  $('connection-note').textContent = standalone ? workspaceServices?.message || '' : unavailable.length ? unavailable.join('、') + '暂不可用' : '';
  $('connection-note').hidden = Boolean(balanceRefreshFailed || !$('connection-note').textContent);
  const balanceNote = balanceRefreshFailed ? '正在重连，仍可在「面试记录」复盘本机记录。' : remaining === 0 ? '当前没有可用时长，请联系管理员领取。' : '';
  $('interview-notice').textContent = notice || balanceNote;
  $('interview-notice').hidden = !(notice || balanceNote);
  const audioCheckBlocked = (!standalone && !username) || captureBusy || businessBusy || Boolean(interview);
  $('test-audio').disabled = audioCheckBlocked && !audioCheck;
  $('workspace-audio-check').disabled = $('self-test').disabled = audioCheckBlocked || Boolean(audioCheck);
  $('microphone-device').disabled = captureBusy || Boolean(audioCheck);
  if (!captureBusy) {
    $('capture-label').textContent = interview ? '继续采音' : '开始面试';
    const canCapture = !balanceRefreshFailed && (interview ? !endPending : remaining > 0 && healthy);
    $('capture').disabled = businessBusy || Boolean(audioCheck) || (standalone ? !healthy : !username || !canCapture);
    if (standalone) $('long-audio').disabled = $('capture').disabled;
    if (!standalone) {
      $('source').disabled = !interview || Boolean(endPending);
      if (!interview) $('source').value = 'dual';
    }
  }
  if (standalone) {
    $('interview-mode').disabled = businessBusy || captureBusy;
    $('turn-detector').disabled = businessBusy || captureBusy || Boolean(audioCheck);
    $('import-audio').disabled = !healthy || businessBusy || captureBusy || Boolean(audioCheck);
  }
}
function refreshQuotaBalance() {
  if (!business.username || businessBusy) return;
  quotaRefresh ??= window.workbench.refreshBalance()
    .catch(() => { /* 刷新失败通过业务状态显示。 */ })
    .finally(() => { quotaRefresh = undefined; });
  return quotaRefresh;
}
async function refreshWorkspaceServices() {
  const { username, balanceRefreshFailed } = business;
  if ((!standalone && !username) || balanceRefreshFailed) return;
  const check = ++workspaceCheck;
  workspaceServices = undefined;
  showWorkspaceStatus();
  let services;
  try { services = await window.workbench.getServiceStatus(); }
  catch (error) { services = { asr: false, answer: false, message: error.message }; }
  if (check !== workspaceCheck || business.username !== username) return;
  workspaceServices = services;
  showWorkspaceStatus();
  if (standalone && services.asr) void prepareTurnDetector();
}
function openWorkspace(refreshBalance = true) {
  if (!showView('workspace')) return;
  return Promise.all([refreshWorkspaceServices(), !standalone && refreshBalance && refreshQuotaBalance()]);
}
async function loadLedger(append = false) {
  const username = business.username;
  if (!username) return;
  const request = ++ledgerRequest;
  if (!append) {
    ledgerOffset = 0;
    $('ledger-entries').replaceChildren();
    $('ledger-table').hidden = true;
  }
  $('ledger-more').hidden = true;
  $('ledger-status').textContent = '正在读取额度流水…';
  try {
    const { entries } = await window.workbench.listLedger(ledgerOffset);
    if (request !== ledgerRequest || username !== business.username) return;
    for (const entry of entries) {
      const row = document.createElement('tr');
      const delta = entry.gift_delta_seconds + entry.paid_delta_seconds;
      const kind = { gift: '管理员赠送', usage: '面试扣时' }[entry.entry_kind] || entry.entry_kind;
      for (const text of [new Date(entry.created_at).toLocaleString('zh-CN', { hour12: false }), kind,
        `${delta < 0 ? '−' : '+'}${durationText(Math.abs(delta))}`]) {
        const cell = document.createElement('td');
        cell.textContent = text;
        row.append(cell);
      }
      $('ledger-entries').append(row);
    }
    ledgerOffset += entries.length;
    $('ledger-table').hidden = ledgerOffset === 0;
    $('ledger-status').textContent = ledgerOffset ? '' : '暂无额度流水';
    $('ledger-more').hidden = entries.length < LEDGER_PAGE_SIZE;
  } catch (error) {
    if (request !== ledgerRequest || username !== business.username) return;
    $('ledger-status').textContent = `暂时无法读取额度流水：${error.message}`;
    $('ledger-more').hidden = !append;
  }
}
async function refreshQuotaUsage(check) {
  let offset = 0, used = 0, entries;
  try {
    do {
      ({ entries } = await window.workbench.listLedger(offset));
      if (check !== quotaUsageCheck) return;
      for (const entry of entries) {
        if (entry.entry_kind === 'usage') used -= entry.gift_delta_seconds + entry.paid_delta_seconds;
      }
      offset += entries.length;
    } while (entries.length === LEDGER_PAGE_SIZE);
    quotaUsage = { usedSeconds: used };
  } catch {
    if (check !== quotaUsageCheck) return;
    quotaUsage = { failed: true };
  }
  showWorkspaceStatus();
}
function showBusiness(value) {
  const previous = business;
  const hadInterview = previous.interview;
  const wasSignedIn = Boolean(previous.username);
  business = value || {};
  const { username, balance, balanceRefreshFailed, interview, settlement, endPending } = business;
  const signedIn = Boolean(username);
  const sceneEnded = hadInterview && (!interview || hadInterview.interview_session_id !== interview.interview_session_id);
  if (standalone) {
    $('history-nav').hidden = Boolean(interview);
    if (interview && !hadInterview) {
      ++historyRequest;
      clearHistorySelection();
    }
    if (interview && (!hadInterview || sceneEnded) && segmentCount) {
      $('segments').replaceChildren(emptyTranscript);
      $('answers').replaceChildren(emptyAnswers);
      $('segment-count').textContent = segmentCount = 0;
      answerCards.clear();
      selectedAnswer = undefined;
    }
  }
  if (standalone && sceneEnded) {
    resetAutomaticQuestions();
    conversationOptOut = false;
    renderConversation();
  }
  if (username !== previous.username || sceneEnded) {
    chooseLanguage('zh');
    questionQueue = [];
  }
  if (username !== previous.username) window.KnowledgeUI.clearServerDocuments();
  if (interview || username !== previous.username) audioCheck?.abort();
  const recovered = signedIn && previous.balanceRefreshFailed && !balanceRefreshFailed;
  if (recovered || username !== previous.username || balance?.gift_seconds !== previous.balance?.gift_seconds
    || balance?.paid_seconds !== previous.balance?.paid_seconds) {
    quotaUsage = {};
    const check = ++quotaUsageCheck;
    if (signedIn && balance) {
      void refreshQuotaUsage(check);
      if ($('entitlements').hidden === false) void loadLedger();
    }
  }
  $('campus-signed-in').hidden = !signedIn;
  $('campus-ledger').hidden = !signedIn;
  $('interview-end').hidden = !interview;
  $('campus-fields').disabled = businessBusy;
  $('interview-end').disabled = businessBusy;
  $('interview-end').textContent = endPending ? '确认结算' : '结束面试';
  $('capture').classList.toggle('primary', !interview);
  $('capture').classList.toggle('secondary', Boolean(interview));
  $('campus-logout').disabled = $('sidebar-logout').disabled = businessBusy || Boolean(interview);
  $('campus-user').textContent = username || '';
  $('campus-balance').textContent = balance && !balanceRefreshFailed
    ? '赠送 ' + durationText(balance.gift_seconds) + ' · 付费 ' + durationText(balance.paid_seconds)
    : '余额待刷新';
  const charged = settlement ? '本场扣时 ' + durationText(settlement.charged_seconds) : '';
  $('campus-settlement').textContent = charged;
  $('campus-settlement').hidden = !settlement;
  const sessionStatus = interview && !endPending
    ? (interview.elapsed_seconds == null ? '面试进行中' : '本场已用 ' + durationText(interview.elapsed_seconds))
    : charged;
  $('campus-status').textContent = sessionStatus;
  $('campus-status').hidden = !sessionStatus;
  $('kb-server-fields').disabled = Boolean(balanceRefreshFailed);
  $('kb-server-offline').hidden = !balanceRefreshFailed;
  if (hadInterview && !interview && captureSource !== 'selftest') void stopCapture('interview-ended');
  showWorkspaceStatus();
  if (standalone) return;
  if (recovered) void refreshWorkspaceServices();
  window.KnowledgeUI.setSession(signedIn, Boolean(interview), Boolean(balanceRefreshFailed));
  if (signedIn && (recovered || Boolean(hadInterview) !== Boolean(interview)))
    void window.KnowledgeUI.refreshServerDocuments();
  if (wasSignedIn && !signedIn) {
    ++historyRequest;
    clearHistorySelection();
    $('history-list').replaceChildren();
    openCampusAccess();
  }
}
async function businessAction(action, onError = error => toast(error.message)) {
  if (businessBusy) return false;
  businessBusy = true;
  showBusiness(business);
  try {
    showBusiness(await action());
    return true;
  } catch (error) {
    onError(error);
    return false;
  } finally {
    businessBusy = false;
    showBusiness(business);
  }
}
function showCampusError(error) {
  const occupied = error?.code === 'username_taken';
  $('campus-name-error').textContent = occupied ? error.message : '';
  $('campus-name-error').hidden = !occupied;
  $('campus-username').setAttribute('aria-invalid', String(occupied));
  $('campus-form-error').textContent = occupied ? '' : error?.message || '';
  $('campus-form-error').hidden = !error || occupied;
}
function revealCampusPassword(visible) {
  for (const id of ['campus-password', 'campus-confirm']) $(id).type = visible ? 'text' : 'password';
  $('campus-reveal').textContent = visible ? '隐藏密码' : '显示密码';
  $('campus-reveal').setAttribute('aria-pressed', String(visible));
}
function setCampusRegistration(enabled) {
  registering = enabled;
  const title = $('campus-access-title');
  title.textContent = enabled ? '注册校内账号' : '登录';
  title.classList.toggle('sr-only', !enabled);
  $('campus-password-label').textContent = enabled ? '设置密码' : '密码';
  $('campus-password').autocomplete = enabled ? 'new-password' : 'current-password';
  $('campus-username-hint').hidden = $('campus-password-hint').hidden = !enabled;
  $('campus-confirm-field').hidden = $('campus-confirm').disabled = !enabled;
  $('campus-confirm').required = enabled;
  $('campus-login').textContent = enabled ? '注册并登录' : '登录';
  $('campus-mode-prompt').textContent = enabled ? '已有账号？' : '首次使用？';
  $('campus-register').textContent = enabled ? '返回登录' : '注册账号';
  $('campus-password').value = $('campus-confirm').value = '';
  revealCampusPassword(false);
  showCampusError();
}
function openCampusAccess(error) {
  setCampusRegistration(false);
  $('campus-restore').hidden = true;
  $('campus-form').hidden = false;
  showCampusError(error);
  showView('campus-access');
  $('campus-username').focus();
}
async function restoreCampusAccess() {
  showView('campus-access');
  $('campus-form').hidden = true;
  $('campus-restore').hidden = false;
  $('campus-restore-status').textContent = '正在检查登录状态…';
  $('campus-restore-retry').hidden = true;
  let result;
  try { result = await window.workbench.restoreAccount(); }
  catch (error) { result = { business, error }; }
  showBusiness(result.business);
  const { error } = result;
  if (business.username) return enterCampusWorkspace();
  if (!error || ['invalid_session', 'saved_session_unreadable'].includes(error.code)) openCampusAccess(error);
  else {
    $('campus-restore-status').textContent = '暂时无法验证登录状态。请检查网络连接后重试。';
    $('campus-restore-retry').hidden = false;
  }
}
async function loginAccount() {
  showCampusError();
  const username = $('campus-username').value;
  const password = $('campus-password').value;
  if (registering && password !== $('campus-confirm').value) {
    showCampusError({ message: '两次输入的密码不一致' });
    $('campus-confirm').focus();
    return;
  }
  const method = registering ? 'registerAccount' : 'loginAccount';
  const succeeded = await businessAction(async () => {
    const result = await window.workbench[method]({ username, password });
    if (result.error && !result.business.username) throw result.error;
    if (result.error) toast(result.error.message);
    return result.business;
  }, showCampusError);
  if (succeeded && business.username) {
    setCampusRegistration(false);
    return enterCampusWorkspace();
  }
}
function updateConfig(value) {
  config = value;
  $('asr-hotwords').value = config.asr.hotwords;
  $('auto-ask').checked = config.practice.autoAsk;
  updateAnswerStyle(config.practice);

  const answerHint = $('answer-empty')?.querySelector('p');
  if (answerHint && !standalone) answerHint.textContent = '识别出文字后会自动提问，也可以在识别记录里点击「用这句提问」。';
}
$('export-diagnostics').onclick = async () => {
  try { if (await window.workbench.exportDiagnostics()) toast('脱敏诊断日志已导出'); }
  catch (error) { toast(error.message); }
};
function showUpdateStatus(update) {
  $('update-status').textContent = update.message;
  $('install-update').hidden = !update.available;
}
window.workbench.onUpdateStatus?.(showUpdateStatus);
$('install-update').onclick = async () => {
  const button = $('install-update');
  button.disabled = true;
  try { await window.workbench.installUpdate(); }
  catch (error) { toast(error.message); }
  finally { button.disabled = false; }
};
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
  if (longAudioMode) {
    const frames = dualInterview() ? capture.segmenter.frames.length : Math.max(...captureInputs.map(input => input.segmenter.frames.length));
    $('capture-state').textContent = (dualInterview() ? '面试官录音' : '整段收集中') + ' · ' + (frames / 10).toFixed(1) + ' / 300 秒';
  }
  const mean = intervals.length ? Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length) : '—';
  $('diagnostic-summary').textContent = `${captureSource === 'selftest' ? '本地自检' : '采音'} · ${frameCount} 帧 · ${(byteCount / 1024).toFixed(1)} KB · 帧到达间隔约 ${mean} ms`;
}
function audioSourceName(source) {
  return { selftest: '自检音频', file: '音频文件', system: '系统声音', dual: '麦克风和系统声音' }[source] || '麦克风';
}
function speakerLabel(speaker) {
  return speaker === 'candidate' ? '候选人 · ' : speaker === 'interviewer' ? '面试官 · ' : '';
}
function transcriptCard(source, bytes, speaker) {
  $('transcript-empty')?.remove(); segmentCount++; $('segment-count').textContent = segmentCount;
  const item = document.createElement('article'); item.className = 'transcript-item';
  const heading = document.createElement('div'); heading.className = 'item-meta';
  if (standalone && speaker) item.dataset.speaker = speaker;
  const label = standalone && speaker === 'candidate' ? '我（候选人） · ' : speakerLabel(speaker);
  heading.textContent = `${label}${audioSourceName(source)} · ${(bytes / 32000).toFixed(1)} 秒`;
  const text = document.createElement('p'); const status = document.createElement('span'); status.className = 'item-status';
  const meaning = document.createElement('p');
  meaning.className = 'transcript-meaning'; meaning.lang = 'zh'; meaning.hidden = true;
  const actions = document.createElement('div'); actions.className = 'transcript-actions';
  const ask = document.createElement('button');
  ask.type = 'button'; ask.className = 'text-button'; ask.textContent = '用这句提问'; ask.hidden = true;
  actions.append(status, ask);
  item.append(heading, text, meaning, actions); $('segments').prepend(item);
  return { item, text, meaning, status, ask };
}
function showTranscription({ text, meaning, status, ask }, result, id, speaker) {
  text.dir = 'auto';
  text.textContent = result.text || '这一段没有识别到文字';
  status.textContent = `识别完成 · 提交后 ${result.elapsedMs} ms`;
  if (result.text.trim()) {
    if (speaker === 'candidate') {
      status.textContent = result.inDialogue ? '已记入上下文 · 不提问' : '仅本机转写 · 不提问';
      return;
    }
    text.id = `transcript-${id}`;
    meaning.id = `meaning-${id}`;
    ask.setAttribute('aria-describedby', text.id);
    const scene = business.interview?.interview_session_id;
    ask.onclick = () => {
      const queued = questionQueue.findIndex(entry => entry.id === id && entry.auto);
      if (queued >= 0) {
        cancelQueued(questionQueue.splice(queued, 1)[0]);
        runNextQuestion();
        return;
      }
      const card = answerCards.get(id);
      if (standalone && (!card || card.retry)) {
        if (scene !== business.interview?.interview_session_id) return toast('这道题所属的面试已结束');
        if (!cloudEnabled) return openCloudSettings();
        if (card) {
          if (card === selectedAnswer) selectedAnswer = undefined;
          card.article.remove();
          answerCards.delete(id);
        }
      }
      enqueueQuestion(card?.retry ? card.title.textContent : result.text, result.requestId, id, ask);
    };
    ask.hidden = false;
  }
}
function openAutomaticAnswer(id, ask, options, speechEnd) {
  const card = createAnswerCard('正在识别问题…', id, ask, options);
  card.speechEnd = speechEnd;
  card.status.textContent = '等待语音识别';
  automaticAnswers.set(id, card);
  if (speechEnd != null) {
    card.article.classList.add('auto-question');
    showAnswer(card);
  }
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
  window.workbench.ask(result.text, { id, requestId: result.requestId, ...card.options })
    .catch(error => finishCard(id, { type: 'error', message: error.message }));
}
// Only combine adjacent interviewer speech captured with the same permissions.
// A candidate reply starts a new turn, even if the interviewer repeats a prompt.
function interviewerTurn(options, at) {
  if (!automaticTurn || at - automaticTurn.at >= SAME_TURN_MS ||
      automaticTurn.materialsId !== options.materialsId || automaticTurn.conversationId !== options.conversationId ||
      automaticTurn.language !== options.language || automaticTurn.chinese !== options.chinese) {
    automaticTurn = { ...options, seen: new Map(), prefix: '' };
  }
  automaticTurn.at = at;
  return automaticTurn;
}

function automaticQuestion(turn, result, status) {
  const question = result.combined ?? result.text.trim();
  turn.prefix = result.unfinished ? question : '';
  if (!result.isQuestion) return;
  const key = question.normalize('NFKC').toLowerCase().replace(/[\s,。!?、:;…]|\.(?!\d)/gu, '')
    .replace(/^(?:嗯|好的|那请问|请问|我再问一下|再问一遍)+/u, '');
  if (turn.at - turn.seen.get(key) < SAME_TURN_MS) {
    status.textContent = '刚刚已提问 · 已保留转写，可手动再问';
    return;
  }
  turn.seen.set(key, turn.at);
  return question;
}

function newSegment(pcm, source = captureSource, speaker, silenceMs) {
  const autoDetect = speaker === 'interviewer' && captureSource === 'dual-auto';
  const speechEnd = speaker === 'interviewer' && silenceMs != null ? performance.now() - silenceMs : undefined;
  const card = transcriptCard(source, pcm.byteLength, speaker);
  const { item, text, status } = card;
  if (speaker && captureSource === 'dual-auto' && silenceMs != null) {
    item.firstElementChild.textContent += ' · 停顿 ' + silenceMs + ' ms';
  }
  const blocked = requestBlockReason();
  if (source === 'selftest' || blocked) {
    text.textContent = source === 'selftest' ? '本地分帧与断句自检片段' : '已采集到音频片段';
    status.textContent = source === 'selftest' ? '仅本地处理，未发送接口' : blocked + '，片段未上传';
    return;
  }
  text.textContent = '等待识别…'; pendingTranscriptions++; queueStatus();
  const scene = business.interview.interview_session_id;
  const options = questionOptions();
  // A queued local recording must never become a cloud request after a later opt-in.
  const autoRevision = standalone && cloudEnabled && $('auto-ask').checked ? autoAskRevision : null;
  // Keep both speakers in capture order, even if the mic has several segments waiting for ASR.
  const queue = speaker ? 'dual' : source;
  const previous = transcriptionQueues.get(queue) || Promise.resolve();
  const work = previous.then(async () => {
    const reason = requestBlockReason() || (business.interview.interview_session_id !== scene ? '原面试已结束' : '');
    if (reason) {
      status.textContent = reason + '，片段未上传'; pendingTranscriptions--; queueStatus();
      return;
    }
    status.textContent = '正在请求语音识别';
    const id = crypto.randomUUID();
    if (!standalone && $('auto-ask').checked) openAutomaticAnswer(id, card.ask, options);
    try {
      const turn = autoDetect && autoRevision === autoAskRevision ? interviewerTurn(options, speechEnd) : undefined;
      const result = await window.workbench.transcribe(pcm, speaker
        ? { id, speaker, prefix: turn?.prefix, conversationId: options.conversationId, materialsId: options.materialsId } : { id });
      if (standalone && scene !== business.interview?.interview_session_id) return;
      showTranscription(card, result, id, speaker);
      if (speaker === 'candidate') {
        if (result.text.trim()) automaticTurn = undefined;
        return;
      }
      if (autoDetect && result.text.trim()) {
        status.textContent = (result.isQuestion ? '面试官提问' : result.unfinished ? '问题未说完 · 继续听' : '对话记录 · 未自动提问') +
          ' · 说完→文字约 ' + Math.round(performance.now() - speechEnd) + ' ms';
      }
      if (!standalone) {
        if (business.interview?.interview_session_id === scene) startAutomaticAnswer(id, result);
        else finishCard(id, { type: 'cancelled', message: '原面试已结束，未提交回答' });
        return;
      }
      if (autoRevision !== autoAskRevision || !$('auto-ask').checked || !result.text.trim()) return;
      const question = turn ? automaticQuestion(turn, result, status) : result.text;
      if (!question) return;
      if (codexEnabled) {
        enqueueCodexQuestion({ question, requestId: result.requestId, id, ask: card.ask, options,
          auto: { status, label: status.textContent, speechEnd, turn } });
        return;
      }
      openAutomaticAnswer(id, card.ask, options, speechEnd);
      startAutomaticAnswer(id, { ...result, text: question });
    } catch (error) {
      text.textContent = '识别未完成'; status.textContent = error.message; item.classList.add('failed');
      finishCard(id, { type: 'error', message: error.message });
    }
    finally { pendingTranscriptions--; queueStatus(); }
  });
  transcriptionQueues.set(queue, work);
}
function dualInterview() {
  const source = capture ? captureSource : interviewMode;
  return standalone && (source === 'dual' || source === 'dual-auto');
}
function automaticDual() {
  return standalone && (capture ? captureSource : interviewMode) === 'dual-auto';
}
async function prepareTurnDetector() {
  if (!automaticDual() || $('turn-detector').value !== 'smart' || preparingTurn || turnReady) return;
  preparingTurn = true;
  updateAudioMode();
  try {
    await window.workbench.prepareSmartTurn();
    turnReady = true;
  } catch (error) {
    if ($('turn-detector').value === 'smart') {
      $('turn-detector').value = 'silence';
      toast(error.message + '，继续使用固定静音断句');
    }
  } finally {
    preparingTurn = false;
    updateAudioMode();
  }
  // A first download can finish after capture has already started.
  if (captureSource === 'dual-auto' && capture) enableSmartTurn(captureInputs);
}
function enableSmartTurn(inputs) {
  if (!turnReady || $('turn-detector').value !== 'smart') return;
  inputs.forEach(({ options }, index) => {
    options.predictTurn = pcm => window.workbench.predictTurn(pcm);
    // Keep a quick reply behind the other speaker's earlier pending pause.
    options.deferEnd = silence => {
      const other = inputs[1 - index].segmenter;
      return other.voiced >= 2 && other.silence > silence && silence < 1800;
    };
    options.onTurnError = error => {
      if (captureInputs !== inputs || $('turn-detector').value !== 'smart') return;
      for (const channel of inputs) {
        channel.options.predictTurn = channel.options.deferEnd = undefined;
        channel.segmenter.pause = undefined;
      }
      turnReady = false;
      $('turn-detector').value = 'silence';
      updateAudioMode();
      toast(error.message + '，已切回固定静音断句');
    };
  });
}
function selectInterviewMode(mode) {
  if (interviewMode === mode) return;
  interviewMode = mode;
  resetAutomaticQuestions();
  updateAudioMode();
  if (workspaceServices?.asr) void prepareTurnDetector();
  renderConversation(conversationId);
  if (dualInterview() && cloudEnabled && !conversationId && !conversationOptOut) return resetConversation(true);
}
function updateAudioMode() {
  if (standalone) {
    $('mode-auto').setAttribute('aria-pressed', String(interviewMode === 'dual-auto'));
    $('mode-manual').setAttribute('aria-pressed', String(interviewMode === 'dual'));
  }
  $('turn-mode').hidden = !automaticDual();
  $('long-audio').setAttribute('aria-pressed', String(longAudioMode));
  $('long-audio').hidden = automaticDual();
  $('auto-ask-label').textContent = automaticDual() ? '自动回答面试官' : '识别后自动提问';
  if (automaticDual()) {
    $('segmentation-mode').textContent = $('turn-detector').value === 'silence' ? '固定静音断句'
      : preparingTurn ? 'Smart Turn 加载中 · 暂用固定静音' : 'Smart Turn 智能断句';
    if (captureBusy) $('capture-state').textContent = '双路持续转写中';
    return;
  }
  if (dualInterview()) {
    $('long-audio-label').textContent = longAudioMode ? '提交面试官问题' : '录面试官问题';
    $('long-audio').title = 'G 只控制系统录音，最长 5 分钟。麦克风持续转写，暂停采音可停止两路。';
    $('segmentation-mode').textContent = captureBusy ? '麦克风持续转写 · 不提问' : 'G 控制面试官录音';
    if (captureBusy) $('capture-state').textContent = longAudioMode ? '面试官录音中…' : '麦克风开启 · 按 G 录题';
    return;
  }
  if (standalone) $('long-audio').title = '按 G 整段录音，不按停顿分句。再按 G 停止并提交，单段最长 5 分钟。';
  if (standalone) $('long-audio-label').textContent = longAudioMode ? '停止并提交' : '整段录音';
  const submitHint = standalone ? '按 G 停止并提交' : '再次点击按钮，提交整段';
  $('segmentation-mode').textContent = longAudioMode ? submitHint + ' · 最长 5 分钟' : '按停顿分句';
  if (captureBusy) $('capture-state').textContent = longAudioMode ? '整段收集中…' : captureSource === 'selftest' ? '自检中 · 不联网' : '正在采集' + audioSourceName(captureSource);
}
function showActiveCapture() {
  $('capture-label').textContent = captureSource === 'selftest' ? '停止自检' : '暂停采音';
  if (business.interview) $('interview-end').classList.add('recording');
  $('capture').disabled = false;
  $('long-audio').disabled = standalone && captureSource === 'selftest';
  if (standalone && captureSource === 'dual') setInterviewerRecording(longAudioMode);
  else updateAudioMode();
}
async function stopCapture(reason) {
  if (!capture || stopping) return;
  stopping = true;
  $('capture').disabled = true;
  $('long-audio').disabled = true;
  try { await Promise.all(captureInputs.map(input => input.stop({ flush: reason !== 'interview-ended' }))); }
  catch (error) { toast(error.message); }
  finally {
    capture = undefined; captureInputs = []; captureBusy = false; stopping = false;
    longAudioMode = false; updateAudioMode(); $('long-audio').disabled = false;
    $('interview-end').classList.remove('recording');
    $('capture-state').textContent = captureSource === 'selftest' ? '自检完成' : '已停止';
    $('self-test').disabled = false; $('meter-fill').style.width = '0%';
    showWorkspaceStatus();
    if (reason === 'long-audio-limit') toast('长音频已达到 5 分钟，已停止采音并整段提交。');
  }
}
async function startCapture(source, prepareOnly = false) {
  if ((!standalone && !business.username) || captureBusy || audioCheck) return false;
  if (!business.interview && !prepareOnly && source !== 'selftest') { toast('请先开始面试'); return false; }
  if (business.endPending && source !== 'selftest') { toast('正在确认本场结算'); return false; }
  captureBusy = true; captureSource = source; frameCount = 0; byteCount = 0; lastFrameAt = undefined; intervals = [];
  showWorkspaceStatus();
  $('source').disabled = true; $('self-test').disabled = true; $('capture').disabled = true; $('long-audio').disabled = true;
  $('capture-state').textContent = source === 'selftest' ? '正在进行本地自检…' : '正在打开音源…';
  const automatic = standalone && source === 'dual-auto';
  const sources = source === 'dual' || automatic ? ['system', 'microphone'] : [source];
  const dual = standalone && sources.length === 2;
  const inputs = sources.map(input => {
    const speaker = dual ? (input === 'system' ? 'interviewer' : 'candidate') : undefined;
    const options = automatic ? {
      ...config.practice, silenceMs: Math.max(1200, config.practice.silenceMs),
      maxFrames: input === 'system' ? 3000 : 280,
      onPreview: input === 'system' ? pcm => {
        window.workbench.primeTranscription(pcm).catch(error => { if (business.interview) toast(error.message); });
      } : undefined,
    } : config.practice;
    const audio = new window.AudioCapture(options, (rms, bytes) => {
      if (audio.recording) onFrame(rms, bytes);
    }, (pcm, silenceMs) => newSegment(pcm, input, speaker, silenceMs),
      speaker === 'interviewer' ? endInterviewerCapture : stopCapture);
    audio.recording = !prepareOnly && (automatic || speaker !== 'interviewer' || longAudioMode);
    audio.segmenter.setLongAudioMode(longAudioMode && speaker !== 'candidate');
    return audio;
  });
  captureInputs = inputs;
  capture = captureInputs[0];
  if (automatic) enableSmartTurn(inputs);
  try {
    const ready = await Promise.allSettled(inputs.map((input, index) => sources[index] === 'selftest'
      ? input.selfTest() : input.start(sources[index], $('microphone-device').value)));
    if (captureInputs !== inputs) {
      await Promise.allSettled(inputs.map(input => input.stop({ flush: false })));
      return false;
    }
    const failed = ready.findIndex(result => result.status === 'rejected');
    if (failed >= 0) throw new Error(audioSourceName(sources[failed]) + '检查失败 · ' + ready[failed].reason.message);
    if (prepareOnly) $('capture-state').textContent = '正在开场…';
    else showActiveCapture();
    return true;
  } catch (error) {
    await stopCapture('interview-ended'); $('capture-state').textContent = '音源打开失败'; toast(error.message);
    return false;
  }
}
async function refreshMicrophones() {
  try {
    const devices = await globalThis.navigator?.mediaDevices?.enumerateDevices();
    if (!devices) return;
    const select = $('microphone-device'), selected = select.value;
    for (const field of Array.from(select.options).slice(1)) field.remove();
    const inputs = devices.filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default');
    inputs.forEach((device, index) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent = device.label || '麦克风 ' + (index + 1);
      select.append(option);
    });
    if (inputs.some(device => device.deviceId === selected)) select.value = selected;
  } catch { /* 系统默认麦克风仍可使用，实际打开时展示错误。 */ }
}
function setChannelStatus(source, state, message) {
  $(source + '-channel').dataset.state = state;
  $(source + '-test-status').textContent = message;
}
function resetChannelMeter(source) {
  const wave = $(source + '-wave');
  wave.replaceChildren(...Array.from({ length: 36 }, () => document.createElement('i')));
  $(source + '-level-label').textContent = '输入电平';
  $(source + '-level').textContent = '— dBFS';
  $(source + '-meter').value = -60;
}
function showChannelLevel(source, rms) {
  const db = Math.round(20 * Math.log10(rms));
  const level = Math.max(-60, db);
  $(source + '-level').textContent = (rms === 0 ? '−∞' : db) + ' dBFS';
  $(source + '-meter').value = level;
  return (level + 60) / 60;
}
async function checkChannel(source, deviceId, signal) {
  resetChannelMeter(source);
  setChannelStatus(source, 'checking', '正在检测…');
  const wave = $(source + '-wave');
  let frames = 0, peak = 0;
  const probe = new window.AudioCapture(config.practice, rms => {
    frames++;
    peak = Math.max(peak, rms);
    const bar = wave.firstElementChild;
    bar.style.height = (showChannelLevel(source, rms) * 100) + '%';
    wave.appendChild(bar);
  }, () => {}, () => {});
  try {
    await probe.checkInput(source, deviceId, signal);
    $(source + '-level-label').textContent = '采样峰值';
    if (frames) showChannelLevel(source, peak);
    const result = !frames ? '通道已打开 · 暂无音频帧' : peak < 0.001 ? '已就绪 · 当前安静' : '已就绪 · 检测到声音';
    setChannelStatus(source, 'ready', result);
    return true;
  } catch (error) {
    if (signal.aborted) { setChannelStatus(source, 'idle', '已停止'); return false; }
    const message = {
      NotAllowedError: '访问未获允许，请检查采集权限',
      NotFoundError: '未找到可用的音频设备',
      OverconstrainedError: '所选麦克风不可用，请重新选择',
      NotReadableError: '设备不可读取，请检查连接或占用',
    }[error.name] || error.message;
    setChannelStatus(source, 'error', message);
    return false;
  }
}
async function testAudioInputs() {
  if (audioCheck) { audioCheck.abort(); return; }
  if ((!standalone && !business.username) || businessBusy || captureBusy || business.interview) return;
  audioCheck = new AbortController();
  const { signal } = audioCheck;
  $('test-audio').textContent = '停止自测';
  $('audio-check-summary').textContent = '正在本机检测麦克风和电脑声音…';
  showWorkspaceStatus();
  try {
    // Request loopback in the same user gesture; both channels finish independently.
    const results = await Promise.all(['system', 'microphone'].map(source =>
      checkChannel(source, $('microphone-device').value, signal)));
    const count = results.filter(Boolean).length;
    $('audio-check-summary').textContent = signal.aborted ? '自测已停止。' :
      count === 2 ? '两路采集通道均可打开，设备已释放。' : `已完成自测，${count}/2 路可用。请检查上方提示。`;
    if (!signal.aborted) void refreshMicrophones();
  } finally {
    audioCheck = undefined;
    $('test-audio').textContent = '重新自测';
    showWorkspaceStatus();
  }
}
function cancelQueued({ ask, auto }) {
  ask.textContent = '用这句提问';
  auto.status.textContent = '已取消排队 · 保留转写，可手动提问';
}

function resetAutomaticQuestions() {
  autoAskRevision++;
  automaticTurn = undefined;
  clearTimeout(questionTimer);
  for (const entry of questionQueue) if (entry.auto) cancelQueued(entry);
  questionQueue = questionQueue.filter(entry => !entry.auto);
  queueStatus();
  updateStopButton();
}

function enqueueCodexQuestion(entry) {
  const { question, auto, ask } = entry;
  const last = questionQueue.at(-1);
  // Never rewrite an already submitted prompt or join two independent questions.
  if (auto.turn && last?.auto?.turn === auto.turn && auto.speechEnd - last.auto.speechEnd < SAME_TURN_MS &&
      /^(?:我的意思是|我是说|我指的是|具体来说|换句话说|补充一下|再(?:详细|具体|展开|补充)|这个展开)/u.test(question)) {
    last.question += '\n' + question;
    last.auto.speechEnd = auto.speechEnd;
    auto.status.textContent = '已合并到上一道待提交的问题';
    return;
  }
  questionQueue.push(entry);
  auto.status.textContent = '等待 Codex 提交 · 继续转写';
  ask.textContent = '取消排队';
  runNextQuestion();
}

function enqueueQuestion(question, requestId, id, ask) {
  if (answerCards.has(id)) { showAnswer(answerCards.get(id)); return; }
  const blocked = requestBlockReason();
  if (blocked) { toast(blocked); return; }
  if (questionQueue.some(entry => entry.id === id)) return;
  const entry = { question, requestId, id, ask, options: questionOptions() };
  const firstAuto = questionQueue.findIndex(pending => pending.auto);
  if (firstAuto === -1) questionQueue.push(entry);
  else questionQueue.splice(firstAuto, 0, entry);
  runNextQuestion();
}
async function runNextQuestion() {
  clearTimeout(questionTimer);
  // Revoking document access while a question waits must not send the old prompt.
  while (questionQueue[0]?.auto && questionQueue[0].options.materialsId !== window.MaterialsUI.activeId) {
    cancelQueued(questionQueue.shift());
  }
  queueStatus();
  updateStopButton();
  if (answering || !questionQueue.length) return;
  const wait = codexReadyAt - performance.now();
  if (questionQueue[0].auto && wait > 0) {
    questionTimer = setTimeout(runNextQuestion, Math.ceil(wait));
    return;
  }
  answering = true;
  const { question, requestId, id, ask, options, auto } = questionQueue.shift();
  queueStatus();
  currentAnswer = createAnswerCard(question, id, ask, options);
  if (auto) {
    auto.status.textContent = auto.label + ' · 已提交 Codex';
    currentAnswer.speechEnd = auto.speechEnd;
    if (auto.speechEnd != null) {
      currentAnswer.article.classList.add('auto-question');
      showAnswer(currentAnswer);
    }
  }
  if (codexEnabled) codexReadyAt = performance.now() + CODEX_AUTO_GAP_MS;
  updateStopButton();
  try { await window.workbench.ask(question, { id, requestId, ...options }); }
  catch (error) { finishCard(id, { type: 'error', message: error.message }); }
}
function selectAnswer(card) {
  if (card === selectedAnswer) return;
  selectedAnswer?.ask.setAttribute('aria-current', 'false');
  selectedAnswer = card;
  card.ask.setAttribute('aria-current', 'true');
}
function showAnswer(card) {
  const answers = $('answers');
  selectAnswer(card);
  answers.scrollTop += card.article.getBoundingClientRect().top - answers.getBoundingClientRect().top;
}
function appendAnswerLine(body, kind, code) {
  const line = document.createElement(kind === 'code' ? 'pre' : 'p');
  line.className = 'line-' + kind;
  line.dir = 'auto';
  if (kind === 'meaning' || kind === 'translation') line.lang = 'zh';
  else if (kind === 'target') line.lang = code;
  body.append(line);
  return line;
}

function renderAnswerText(body, content, presentation, appendReviewText) {
  const appendText = appendReviewText || ((node, text) => node.append(text));
  body.replaceChildren();
  if (presentation?.kinds?.length) {
    content.split('\n').forEach((text, i) => {
      appendAnswerLine(body, presentation.kinds[i], presentation.code).textContent = text;
    });
    return;
  }
  body.dir = 'auto';
  let list, code;
  for (const line of content.split(/\r?\n/)) {
    if (standalone && /^ *`{3}/.test(line)) {
      list = undefined;
      if (code) code = undefined;
      else {
        code = document.createElement('pre');
        code.className = 'line-code';
        body.append(code);
      }
      continue;
    }
    if (code) { code.append(line + '\n'); continue; }
    if (standalone && !line.trim()) { list = undefined; continue; }
    const heading = standalone && /^#{1,6}\s+(.+)$/.exec(line);
    const marker = /^(?:([-+*])|(\d+)\.)\s+(.*)$/.exec(line.trimStart());
    if (marker) {
      const name = marker[1] ? 'ul' : 'ol';
      if (list?.tagName.toLowerCase() !== name) {
        list = document.createElement(name);
        if (name === 'ol') list.start = Number(marker[2]);
        body.append(list);
      }
    } else list = undefined;
    const node = document.createElement(list ? 'li' : heading ? 'h4' : 'p');
    const text = marker?.[3] ?? heading?.[1] ?? line;
    let offset = 0;
    const inline = standalone ? /\*\*([^*]+)\*\*|`([^`]+)`/g : /\*\*([^*]+)\*\*/g;
    for (const match of text.matchAll(inline)) {
      appendText(node, text.slice(offset, match.index));
      const span = document.createElement(match[1] ? 'strong' : 'code');
      if (match[1] && appendReviewText) appendText(span, match[1]);
      else span.textContent = match[1] ?? match[2];
      node.append(span);
      offset = match.index + match[0].length;
    }
    appendText(node, text.slice(offset) || (text ? '' : '\u00a0'));
    (list || body).append(node);
  }
}
function createAnswerCard(question, id, ask, options = {}) {
  $('answer-empty')?.remove();
  const article = document.createElement('article'); article.className = 'answer-item';
  article.id = `answer-${id}`;
  const style = answerSkills.find(skill => skill.id === config.practice.answerSkill).name;
  const label = options.language ? style + ' · ' + languageLabel(options.language, options.chinese) : style;
  const tag = document.createElement('span'); tag.className = 'answer-tag'; tag.textContent = (standalone ? '云端 · ' : '服务端 · ') + label;
  const title = document.createElement('h3'); title.dir = 'auto'; title.textContent = question;
  const body = document.createElement('div'); body.className = 'answer-body'; body.textContent = '等待模型返回…';
  const status = document.createElement('div'); status.className = 'answer-meta'; status.textContent = '已提交问题';
  const cancel = document.createElement('button');
  cancel.className = 'text-button'; cancel.textContent = '停止此题';
  cancel.onclick = () => {
    window.workbench.stopAnswer(id).catch(error => toast(error.message));
    finishCard(id, { type: 'cancelled', message: '已停止生成' });
  };
  article.append(tag, title, body, status, cancel); $('answers').append(article);
  ask.textContent = '查看回答';
  ask.setAttribute('aria-controls', article.id);
  const card = { id, article, tag, label, options, title, body, status, cancel, ask, content: '' };
  answerCards.set(id, card);
  if (!selectedAnswer) selectAnswer(card);
  return card;
}
function showEvidence(card, { hits, spokenRecall, spoken }) {
  const panel = document.createElement('section');
  panel.className = 'local-evidence';
  const elapsed = card.speechEnd == null ? '' : ' · 问完→' + (spoken ? '原话' : '资料') + '约 ' + Math.round(performance.now() - card.speechEnd) + ' ms';
  if (spoken) hits = [{ name: '候选人', heading: spoken.recalled ? '早前麦克风转写' : '麦克风转写', ...spoken }];
  if (!hits.length) {
    panel.textContent = spokenRecall ? '本题参考候选人实际发言' : '未匹配到本机资料';
  } else {
    const detail = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = (spoken ? '本场原话' : '资料原文 · ' + hits.length + ' 段') + elapsed;
    detail.append(summary);
    for (const hit of hits) {
      const label = document.createElement('strong');
      label.textContent = hit.name + ' · ' + hit.heading;
      const text = document.createElement('p');
      text.textContent = hit.text;
      detail.append(label, text);
    }
    const quote = document.createElement('div');
    quote.className = 'evidence-preview';
    const source = document.createElement('strong');
    source.textContent = hits[0].name + ' · ' + hits[0].heading;
    quote.append(source);
    const text = hits[0].excerpt.replace(/^#{1,6}\s+[^\n]+\n/u, '').trim().replace(/^[-*+] /u, '');
    let offset = 0;
    for (const match of text.matchAll(/\*\*([^*\n]+)\*\*|\b(?:P\d{2,3}|\d+(?:[,.]\d+)*%?|[a-z]+(?:_[a-z]+)+)/gi)) {
      const mark = document.createElement('mark');
      mark.textContent = match[1] ?? match[0];
      quote.append(text.slice(offset, match.index), mark);
      offset = match.index + match[0].length;
    }
    quote.append(text.slice(offset));
    panel.append(detail, quote);
  }
  card.body.before(panel);
}
function completeCard(card, event) {
  card.cancel.remove();
  if (event.type === 'done') {
    card.status.textContent = event.skipped ? '未识别到问题，已跳过回答' : `已完成 · 回答请求→首字 ${event.firstMs ?? '—'} ms · 回答耗时 ${event.totalMs} ms`;
    if (card.speechFirstMs != null) card.status.textContent += ' · 问完→首字约 ' + card.speechFirstMs + ' ms';
    if (standalone && card.content) {
      card.article.classList.add('has-answer');
      if (card.speechEnd != null) {
        card.status.textContent += card.speechLeadMs == null
          ? ' · 问完→短答完成约 ' + Math.round(performance.now() - card.speechEnd) + ' ms'
          : ' · 问完→前 16 字约 ' + card.speechLeadMs + ' ms';
      }
    }
    if (!card.content) card.body.textContent = event.skipped ? '这一段没有识别到文字' : '模型完成请求，但没有返回文字内容';
  } else {
    card.status.textContent = event.message;
    card.article.classList.toggle('failed', event.type === 'error');
    if (standalone) {
      card.retry = true;
      card.ask.textContent = '重新提问';
    }
    if (!card.content) card.body.textContent = event.type === 'cancelled' ? '本次回答已停止' : '没有取得回答';
  }
}
function finishCard(id, event) {
  if (currentAnswer?.id === id) {
    if (codexEnabled && event.code === 'CODEX_LIMIT') {
      $('auto-ask').checked = config.practice.autoAsk = false;
      resetAutomaticQuestions();
      questionQueue = [];
      updateCloudAction();
      toast('Codex 限流或额度不足，已暂停自动回答。本机转写不受影响，请稍后手动恢复。');
    }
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
  if (event.type === 'local-evidence') {
    showEvidence(card, event);
  } else if (event.type === 'knowledge') {
    window.KnowledgeUI.showKnowledgeStatus(card.article, event);
  } else if (event.type === 'queued' || event.type === 'start') {
    card.waiting = event.type === 'queued'; queueStatus();
    if (event.question) card.title.textContent = event.question;
    card.status.textContent = event.type === 'queued' ? '已识别，等待服务端回答' : '正在请求回答模型';
    if (event.model) card.tag.textContent = `${event.model} · ${card.options.language ? card.label : event.styleName}`;
    if (event.roleName) card.tag.textContent += ' · ' + event.roleName;
    if (event.retrieval === 'native') card.tag.textContent += ' · Codex 原生会话';
    else if (event.retrieval) card.tag.textContent += event.retrieval === 'tool' ? ' · Codex 自主检索' : ' · 本机检索';
    else if (event.materialCount) card.tag.textContent += ' · 附 ' + event.materialCount + ' 份全文';
    if (event.historyCount) card.tag.textContent += ' · 前文 ' + event.historyCount + ' 题';
    if (event.dialogueCount) card.tag.textContent += ' · 双路前文 ' + event.dialogueCount + ' 段';
    if (event.recalledCount) card.tag.textContent += '（含早前摘录 ' + event.recalledCount + ' 段）';
  } else if (event.type === 'delta') {
    card.content += event.delta;
    if (standalone && !card.options.chinese && event.firstMs == null) return;
    if (card.speechEnd != null && card.speechFirstMs == null && event.firstMs != null) {
      card.speechFirstMs = Math.round(performance.now() - card.speechEnd);
    }
    if (standalone && card.speechLeadMs == null && card.content.replace(/[\s*#`]/g, '').length >= 16) {
      card.article.classList.add('has-answer');
      if (card.speechEnd != null) card.speechLeadMs = Math.round(performance.now() - card.speechEnd);
    }
    if (card.options.chinese && event.lineKind) {
      if (!card.line) card.body.replaceChildren();
      card.line = appendAnswerLine(card.body, event.lineKind, card.options.language);
      card.liveMeaning = event.lineKind === 'meaning' ? $(`meaning-${card.id}`) : null;
      if (card.liveMeaning) {
        card.liveMeaning.hidden = false;
        card.ask.setAttribute('aria-describedby', `transcript-${card.id} ${card.liveMeaning.id}`);
      }
    }
    if (card.line) {
      const fragment = event.lineKind ? event.delta.replace(/^\n/, '') : event.delta;
      card.line.append(fragment);
      card.liveMeaning?.append(fragment);
    } else renderAnswerText(card.body, card.content);
    card.status.textContent = card.speechFirstMs == null ? `生成中 · 首字 ${event.firstMs} ms`
      : `生成中 · 问完→首字约 ${card.speechFirstMs} ms`;
  } else if (['done', 'error', 'cancelled'].includes(event.type)) {
    finishCard(event.id, event);
  }
});
$('answers').onscroll = () => {
  const area = $('answers');
  if (area.scrollHeight <= area.clientHeight) return;
  const top = area.getBoundingClientRect().top + 12;
  let visible;
  for (const card of answerCards.values()) {
    if (visible && card.article.getBoundingClientRect().top > top) break;
    visible = card;
  }
  if (area.scrollHeight - area.clientHeight - area.scrollTop <= 2) visible = [...answerCards.values()].at(-1);
  if (visible) selectAnswer(visible);
};

function clearHistoryAudio() {
  ++historyAudioRequest;
  historyAudio.pause();
  historyAudio.hidden = true;
  historyAudio.removeAttribute('src');
  if (standalone) historyAudio.remove();
  if (historyAudioUrl) URL.revokeObjectURL(historyAudioUrl);
  historyAudioUrl = undefined;
}
function showHistoryQuestion(question) {
  clearHistoryAudio();
  historyQuestion = question;
  $('history-detail').scrollTop = 0;
  const display = question?.presentation;
  $('history-question').textContent = speakerLabel(display?.speaker) + (question?.text || (question ? '录音片段' : '本场暂无问题'));
  $('history-language').hidden = !display?.code;
  if (display?.code) $('history-language').textContent = languageLabel(display.code, display.chinese);
  const empty = display?.speaker === 'candidate' ? '候选人发言，不生成 AI 回答' : '暂无回答';
  renderAnswerText($('history-answer'), question?.answer || (question ? empty : ''), display);
  $('history-audio-actions').hidden = !question?.hasAudio;
  for (const button of historySession.questions.children) button.setAttribute('aria-current', String(button.dataset.question === question?.id));
}
function clearHistorySelection() {
  if (standalone) {
    historySession?.toggle.removeAttribute('aria-current');
    $('history-loading').hidden = true;
    $('history-turns').replaceChildren();
    $('history-report-text').replaceChildren();
    $('history-chat').replaceChildren();
    $('history-chat-state').hidden = $('history-composer').hidden = true;
    $('history-input').value = '';
  } else if (historySession) {
    historySession.toggle.setAttribute('aria-expanded', 'false');
    historySession.questions.hidden = true;
    historySession.questions.replaceChildren();
  }
  historySession = historyRecord = historyQuestion = undefined;
  $('history-detail').hidden = true;
  clearHistoryAudio();
}
async function toggleHistorySession(session, questionId) {
  if (standalone && historySession === session && historyRecord) return;
  const check = ++historyRequest;
  const wasExpanded = !standalone && historySession === session;
  clearHistorySelection();
  if (wasExpanded) return;
  historySession = session;
  const status = standalone ? $('history-loading') : document.createElement('p');
  if (standalone) {
    session.toggle.setAttribute('aria-current', 'true');
    status.hidden = false;
    status.textContent = '正在读取本场对话…';
  } else {
    session.toggle.setAttribute('aria-expanded', 'true');
    session.questions.hidden = false;
    status.className = 'history-question-status';
    status.setAttribute('role', 'status');
    status.textContent = '正在读取本场问题…';
    session.questions.replaceChildren(status);
  }
  try {
    const record = await window.workbench.getInterviewRecord(session.id);
    if (check !== historyRequest) return;
    $('history-remove').disabled = business.interview?.interview_session_id === record.id;
    if (standalone) {
      window.LocalHistory.show(session, record);
      historyRecord = record;
      status.hidden = true;
      $('history-detail').hidden = false;
      $('history-timeline').scrollTop = $('history-report').scrollTop = 0;
      return;
    }
    historyRecord = record;
    const summary = record.chargedSeconds === undefined ? ' · 结算待确认' : ' · 扣时 ' + durationText(record.chargedSeconds);
    $('history-title').textContent = new Date(record.startedAt).toLocaleString('zh-CN') + summary;
    $('history-session-id').textContent = record.id;
    session.questions.replaceChildren();
    for (const question of record.questions) {
      const button = document.createElement('button');
      button.className = 'button quiet'; button.type = 'button'; button.dataset.question = question.id;
      button.textContent = button.title = speakerLabel(question.presentation?.speaker) + (question.text || '录音片段');
      button.onclick = () => showHistoryQuestion(question);
      session.questions.append(button);
    }
    showHistoryQuestion(record.questions.find(question => question.id === questionId) || record.questions[0]);
    $('history-detail').hidden = false;
  } catch (error) { if (check === historyRequest) status.textContent = error.message; }
}
async function openInterviewHistory() {
  const selectedId = historySession?.id, questionId = historyQuestion?.id;
  const check = ++historyRequest;
  const status = $('history-status'), list = $('history-list');
  clearHistorySelection();
  list.replaceChildren();
  list.hidden = true;
  $('history-empty').hidden = true;
  $('history-space').hidden = true;
  status.textContent = '正在读取面试记录…';
  try {
    const { entries, storageBytes, warning } = await window.workbench.listInterviewRecords();
    if (check !== historyRequest) return;
    let selected;
    for (const [index, record] of entries.entries()) {
      if (standalone) {
        const session = window.LocalHistory.createSession(record);
        list.append(session.toggle);
        if (!selected || record.id === selectedId) selected = session;
        continue;
      }
      const group = document.createElement('div');
      const questions = document.createElement('div');
      questions.className = 'history-session-questions';
      questions.id = `history-session-questions-${index}`;
      questions.hidden = true;

      const toggle = document.createElement('button');
      toggle.className = 'history-session-toggle'; toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-controls', questions.id);
      const date = document.createElement('span');
      date.textContent = new Date(record.startedAt).toLocaleString('zh-CN');
      const count = document.createElement('span');
      count.className = 'history-session-count'; count.textContent = record.questionCount + ' 题';
      toggle.append(date, count);
      group.append(toggle, questions);
      list.append(group);

      const session = { id: record.id, toggle, questions };
      toggle.onclick = () => toggleHistorySession(session);
      if (!selected || record.id === selectedId) selected = session;
    }
    list.hidden = !entries.length;
    const size = storageBytes < 1024 ? storageBytes + ' B' : storageBytes < 1024 ** 2
      ? (storageBytes / 1024).toFixed(1) + ' KiB' : (storageBytes / 1024 ** 2).toFixed(1) + ' MiB';
    $('history-space').textContent = (standalone ? '共 ' + entries.length + ' 场 · 本机占用 ' : '本账号记录占用 ') + size;
    $('history-space').hidden = false;
    $('history-empty').hidden = !standalone || Boolean(entries.length);
    status.textContent = warning || (entries.length || standalone ? '' : '暂无面试记录');
    if (selected) await toggleHistorySession(selected, selected.id === selectedId ? questionId : undefined);
  } catch (error) { if (check === historyRequest) status.textContent = error.message; }
}
async function playHistoryAudio(question, container) {
  clearHistoryAudio();
  const check = historyAudioRequest;
  try {
    const bytes = await window.workbench.getInterviewAudio(historyRecord.id, question.id);
    if ($('interview-history').hidden || check !== historyAudioRequest) return;
    historyAudioUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    if (container) container.append(historyAudio);
    historyAudio.src = historyAudioUrl;
    historyAudio.hidden = false;
    await historyAudio.play();
  } catch (error) { if (check === historyAudioRequest) toast(error.message); }
}
$('history-play').onclick = () => playHistoryAudio(historyQuestion);
$('history-save-audio').onclick = () => window.workbench.saveInterviewAudio(historyRecord.id, historyQuestion.id).catch(error => toast(error.message));
async function exportHistory(button, save) {
  button.disabled = true;
  try {
    const file = await save(historyRecord.id);
    if (file) toast('已导出到 ' + file);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}
$('history-export').onclick = () => exportHistory($('history-export'), window.workbench.exportInterviewRecord);
$('history-dialogue').onclick = () => exportHistory($('history-dialogue'), window.workbench.exportDialogue);
$('history-remove').onclick = async () => {
  try { if (await window.workbench.removeInterviewRecord(historyRecord.id)) await openInterviewHistory(); }
  catch (error) { toast(error.message); }
};

for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => {
  if (button.dataset.view === 'workspace') return openWorkspace();
  if (!showView(button.dataset.view)) return;
  if (button.dataset.view === 'settings') void refreshMicrophones();
  if (button.dataset.view === 'knowledge' && !standalone) window.KnowledgeUI.refreshServerDocuments();
  if (button.dataset.view === 'interview-history') return openInterviewHistory();
  if (button.dataset.view === 'entitlements') return Promise.all([refreshQuotaBalance(), loadLedger()]);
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
function setWorkspaceOverview(visible) {
  workspaceOverview.hidden = !visible;
  overviewToggle.setAttribute('aria-expanded', String(!workspaceOverview.hidden));
  overviewToggle.textContent = workspaceOverview.hidden ? '展开顶部' : '收起顶部';
}
overviewToggle.onclick = () => setWorkspaceOverview(workspaceOverview.hidden);
const privacyToggle = $('window-privacy');
privacyToggle.onchange = async () => {
  const enabled = privacyToggle.checked;
  privacyToggle.disabled = true;
  try { privacyToggle.checked = await window.workbench.setWindowPrivacy(enabled); }
  catch (error) { privacyToggle.checked = !enabled; toast(`窗口隐私切换失败：${error.message}`); }
  finally { privacyToggle.disabled = false; }
};
$('campus-form').onsubmit = event => { event.preventDefault(); return loginAccount(); };
$('campus-register').onclick = () => setCampusRegistration(!registering);
$('campus-reveal').onclick = () => revealCampusPassword($('campus-password').type === 'password');
$('campus-username').oninput = () => showCampusError();
$('campus-password').oninput = () => showCampusError();
$('campus-confirm').oninput = () => showCampusError();
$('campus-restore-retry').onclick = restoreCampusAccess;
$('campus-logout').onclick = $('sidebar-logout').onclick = () => {
  $('sidebar-quota-popover').hidePopover();
  return businessAction(async () => {
    await quotaRefresh;
    return business.username ? window.workbench.logoutAccount() : business;
  });
};
$('ledger-more').onclick = () => loadLedger(true);
$('test-audio').onclick = testAudioInputs;
$('workspace-audio-check').onclick = () => {
  if (showView('settings')) return testAudioInputs();
};
$('microphone-device').onchange = () => {
  resetChannelMeter('microphone');
  setChannelStatus('microphone', 'idle', '待检测');
  $('audio-check-summary').textContent = '麦克风已切换，可重新自测。';
};
async function toggleCapture() {
  if ($('capture').disabled) return;
  if (capture) return stopCapture();
  if (business.interview) return startCapture(standalone ? interviewMode : $('source').value);
  const started = await businessAction(async () => {
    if (!await startCapture(standalone ? interviewMode : 'dual', true)) return business;
    if (standalone && cloudState?.persistent && dualInterview() && window.MaterialsUI.native && !conversationId && !conversationOptOut) {
      await resetConversation(true);
    }
    return window.workbench.startInterview(standalone ? questionOptions() : undefined);
  });
  if (!started || !business.interview) { await stopCapture('interview-ended'); return; }
  for (const input of captureInputs) input.recording = true;
  showActiveCapture();
  if (!standalone) {
    showView('workspace');
    setWorkspaceOverview(false);
  }
}
$('capture').onclick = toggleCapture;
$('interview-end').onclick = () => businessAction(async () => {
  if (standalone) {
    $('auto-ask').checked = false;
    updateCloudAction();
    $('stop-answer').onclick();
    await stopCapture();
    await Promise.all(transcriptionQueues.values());
    $('capture-state').textContent = '已停止';
  } else if (captureSource !== 'selftest') await stopCapture('interview-ended');
  return window.workbench.endInterview();
});
window.workbench.onBusinessState(showBusiness);
window.workbench.onRecordWarning(toast);
$('sidebar-quota-popover').ontoggle = event => {
  if (event.newState === 'open') return refreshQuotaBalance();
};
if (!standalone) {
  window.onfocus = refreshQuotaBalance;
  window.ononline = refreshQuotaBalance;
  window.onoffline = refreshQuotaBalance;
  setInterval(() => { if (!document.hidden) void refreshQuotaBalance(); }, QUOTA_REFRESH_INTERVAL_MS);
}
function endInterviewerCapture(reason) {
  if (reason !== 'long-audio-limit') return stopCapture(reason);
  setInterviewerRecording(false);
  toast('面试官录音已满 5 分钟，已提交。麦克风继续转写。');
}
function setInterviewerRecording(enabled) {
  longAudioMode = enabled;
  capture.recording = enabled;
  if (capture.stream) capture.stream.getAudioTracks()[0].enabled = enabled;
  capture.segmenter.setLongAudioMode(enabled);
  updateAudioMode();
}
function toggleLongAudio() {
  if (automaticDual()) return;
  if (capture && dualInterview()) return setInterviewerRecording(!longAudioMode);
  if (standalone && longAudioMode) return stopCapture();
  longAudioMode = !longAudioMode;
  for (const input of captureInputs) input.segmenter.setLongAudioMode(longAudioMode);
  updateAudioMode();
  if (standalone && !capture) return toggleCapture();
}
$('long-audio').onclick = toggleLongAudio;
if (standalone) {
  $('turn-detector').onchange = () => {
    updateAudioMode();
    return prepareTurnDetector();
  };
  $('mode-auto').onclick = () => selectInterviewMode('dual-auto');
  $('mode-manual').onclick = () => selectInterviewMode('dual');
  updateAudioMode();
  window.onkeydown = event => {
    if (event.code !== 'KeyG' && event.key !== 'g' && event.key !== 'G') return;
    if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if ($('workspace').hidden || $('long-audio').hidden || $('long-audio').disabled || event.target.isContentEditable ||
        event.target.matches?.('textarea, input:not([type="checkbox"]), [role="textbox"]')) return;
    event.preventDefault();
    return toggleLongAudio();
  };
}
$('self-test').onclick = () => {
  if (showView('workspace')) return startCapture('selftest');
};
$('import-audio').onclick = () => {
  if (captureBusy) { toast('请先停止当前采音，再导入音频'); return; }
  const blocked = requestBlockReason();
  if (blocked && !standalone) { toast(blocked); return; }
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
    if (standalone) {
      if (!business.interview && !await businessAction(() => window.workbench.startInterview(questionOptions()))) return;
      $('capture-state').textContent = '已导入 WAV';
      $('diagnostic-summary').textContent = '本机转写 · WAV · ' + audio.duration.toFixed(1) + ' 秒';
    }
    newSegment(pcm.buffer, 'file');
  } catch (error) { toast(`音频导入失败：${error.message}`); }
  finally { if (context) await context.close(); $('import-audio').disabled = false; }
};
function openCloudSettings() {
  showView('settings');
  $('source-' + cloudSource).focus();
  $('cloud-form').scrollIntoView({ block: 'nearest' });
  void refreshMicrophones();
}

function updateCloudAction() {
  $('cloud-action').textContent = !cloudEnabled ? '设置云端回答'
    : activeService + ($('auto-ask').checked ? ' · 自动提问' : ' · 手动提问');
  $('cloud-action').classList.toggle('enabled', cloudEnabled);
}

function renderConversation(id) {
  if (conversationId !== id) resetAutomaticQuestions();
  conversationId = id;
  if (standalone) window.MaterialsUI.setConversation(id);
  $('conversation-enabled').checked = Boolean(id);
  $('conversation-enabled').disabled = !cloudEnabled;
  $('conversation-clear').disabled = !id;
  $('conversation-hint').textContent = !cloudEnabled ? '请先启用云端回答'
    : id && window.MaterialsUI.native ? (cloudState?.persistent ? '本场原生会话将保存，可在智能复盘中继续交流' : 'Codex 原生会话 · 随题发送新增的双方发言')
    : !id && cloudState?.persistent && dualInterview() && window.MaterialsUI.native && !conversationOptOut ? '开场自动保存连续对话，可手动关闭'
    : automaticDual() && !id && !conversationOptOut ? '自动回答会开启双方上下文，可单独关闭'
    : dualInterview() ? (id ? '近期双方发言与相关旧片段，最多 5000 字' : '麦克风仅本机转写，开启后随题发送')
    : id ? '最近 8 题、上题参考回答与相关旧问题' : '开启后随题发送本场相关问答';
}

async function resetConversation(enabled) {
  $('conversation-enabled').disabled = $('conversation-clear').disabled = true;
  try {
    const id = await window.workbench.resetConversation(enabled);
    if (conversationId) toast('已清空上下文，面试记录保留');
    renderConversation(id);
  } catch (error) {
    renderConversation(conversationId);
    toast(error.message);
  }
}

const apiPresets = {
  official: [
    ['deepseek', 'DeepSeek 官方', 'https://api.deepseek.com'],
    ['qwen', '通义千问 · 阿里云百炼', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
    ['openai', 'OpenAI 官方', 'https://api.openai.com/v1'],
    ['official', '其他官方 API · OpenAI 兼容', ''],
  ],
  third: [
    ['custom', '自定义平台 · OpenAI 兼容', ''],
    ['bailian', '阿里云百炼 · 其他厂商模型', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ],
};
let cloudSource, cloudState, codexModels = [];

function cloudMessage(text, error = false) {
  $('cloud-message').classList.toggle('error', error);
  $('cloud-message').textContent = text;
}

function showApiProfile(item, preset = item?.preset ?? apiPresets[cloudSource][0][0]) {
  const [, , url] = apiPresets[cloudSource].find(entry => entry[0] === preset);
  $('cloud-profiles').value = item?.id ?? '';
  $('cloud-delete').disabled = !item;
  $('cloud-preset').value = preset;
  $('cloud-name').value = item?.name ?? '';
  $('cloud-url').value = item?.baseUrl ?? url;
  $('cloud-model').value = item?.model ?? '';
  $('cloud-key').value = $('cloud-headers').value = $('cloud-extra').value = '';
  $('cloud-key').placeholder = item?.hasKey ? '已设置，地址不变时留空沿用' : '输入对应平台的密钥';
  $('cloud-headers').placeholder = item?.hasHeaders ? '已设置，留空沿用' : '{"X-Org":"demo"}';
  $('cloud-extra').placeholder = item?.hasBody ? '已设置，留空沿用' : '{"temperature":0.2}';
  $('cloud-remember').checked = Boolean(item?.remember);
  $('cloud-advanced').open = false;
  $('cloud-address-note').textContent = ['qwen', 'bailian'].includes(preset)
    ? '可改为其他地域或业务空间的百炼兼容地址，以 /compatible-mode/v1 结尾。'
    : ['openai', 'deepseek'].includes(preset)
      ? '请使用官方平台的密钥。通过其他平台调用该模型，请选“第三方服务”。'
      : '使用 OpenAI 兼容接口，自动补上 /chat/completions。本机服务可用 HTTP，无需密钥时可留空。';
  $('cloud-save').textContent = item ? '保存并使用' : '添加并使用';
  cloudMessage(item ? '可直接使用，或修改后保存。' : '不勾选加密记住时，配置仅在本次运行有效。');
}

function showCloudSource(source, selectedId = cloudState.activeId) {
  cloudSource = source;
  const codex = source === 'codex';
  for (const name of ['codex', 'official', 'third']) {
    $('source-' + name).setAttribute('aria-pressed', String(name === source));
  }
  $('codex-selection').hidden = $('codex-selection').disabled = $('codex-use-local').hidden = !codex;
  $('api-fields').hidden = $('api-fields').disabled = codex;
  $('cloud-save').hidden = codex && !$('codex-model').value;
  $('cloud-key').value = $('cloud-headers').value = $('cloud-extra').value = '';
  if (codex) {
    $('codex-use-local').textContent = cloudState.persistent ? '切回临时会话' : codexEnabled ? '重新读取本机配置' : '一键使用本机 Codex';
    $('codex-persistent').textContent = cloudState.persistent ? '专用登录已启用 · 重新连接' : '登录并启用';
    $('cloud-save').textContent = '使用所选模型';
    cloudMessage(cloudState.persistent ? '原生双路面试会自动开启连续对话。关闭后，新提问使用临时会话。'
      : codexEnabled ? '本机配置有变化时可重新读取。' : '检测模型不会提交面试内容。');
    return;
  }
  const presets = apiPresets[source];
  $('preset-label').textContent = source === 'official' ? '模型厂商' : '服务平台';
  $('cloud-preset').replaceChildren(...presets.map(([value, label]) => new Option(label, value)));
  const items = (cloudState.profiles ?? []).filter(item => presets.some(([key]) => key === item.preset));
  $('cloud-library').hidden = !items.length;
  $('cloud-profiles').replaceChildren(...items.map(item =>
    new Option((item.name ? item.name + ' · ' : '') + item.model + ' · ' + new URL(item.baseUrl).host, item.id)),
    new Option('＋ 添加新配置', ''));
  showApiProfile(items.find(item => item.id === selectedId) ?? items[0]);
}

function setCloudBusy(busy) {
  for (const id of ['codex-connect', 'codex-use-local', 'source-codex', 'source-official', 'source-third', 'cloud-clear', 'cloud-save']) {
    $(id).disabled = busy;
  }
  $('codex-selection').disabled = busy || cloudSource !== 'codex';
  $('api-fields').disabled = busy || cloudSource === 'codex';
}

function showCodexEfforts(preferred) {
  const model = codexModels.find(item => item.model === $('codex-model').value);
  const efforts = model?.efforts ?? (preferred ? [preferred] : []);
  const picker = $('codex-effort');
  picker.replaceChildren(...efforts.map(effort => new Option(effort === 'low' ? 'low · 低延迟' : effort, effort)));
  if (!efforts.length) picker.replaceChildren(new Option('模型默认', ''));
  picker.value = efforts.includes(preferred) ? preferred : efforts.includes('low') ? 'low' : efforts[0] ?? '';
  picker.disabled = !model || !efforts.length;
  $('codex-fast').hidden = !codexEnabled || cloudState.model !== $('codex-model').value ||
    !cloudState.effort || cloudState.effort === 'low' || model?.efforts.includes('low') === false;
}

function showCodexModels(models, preferred, effort) {
  codexModels = models;
  const picker = $('codex-model');
  picker.replaceChildren(...models.map(({ model, isDefault }) => new Option(model + (isDefault ? '（默认）' : ''), model)));
  picker.value = models.find(item => item.model === preferred)?.model
    ?? models.find(item => item.isDefault)?.model ?? models[0].model;
  showCodexEfforts(picker.value === preferred ? effort : undefined);
  $('codex-options').hidden = $('cloud-save').hidden = false;
  $('codex-refresh').textContent = '重新检测';
}

async function refreshCodexModels() {
  setCloudBusy(true);
  cloudMessage('正在检查本机 Codex 的 ChatGPT 登录和可用模型…');
  try {
    showCodexModels(await window.workbench.listCodexModels(), $('codex-model').value, $('codex-effort').value);
    cloudMessage('检测到 ' + codexModels.length + ' 个可用模型，点击“使用所选模型”后生效。');
  } catch (error) {
    cloudMessage(error.message, true);
  } finally { setCloudBusy(false); }
}

function renderCloud(status, warning) {
  cloudState = status;
  resetAutomaticQuestions();
  cloudEnabled = status.enabled;
  codexEnabled = status.provider === 'codex';
  if (!codexEnabled) $('codex-fast').hidden = true;
  activeService = [status.service, status.model].filter(Boolean).join(' · ');
  $('codex-connect').hidden = cloudEnabled || Boolean(warning);
  renderConversation();
  window.MaterialsUI.setCloud(cloudEnabled, status.provider);
  $('cloud-status').textContent = cloudEnabled
    ? [activeService, status.effort].filter(Boolean).join(' · ') : '仅本机转写';
  $('cloud-clear').hidden = !cloudEnabled && !warning;
  $('cloud-clear').textContent = warning ? '清除不可用配置' : '停用回答';
  if (codexEnabled && status.codexModels) {
    showCodexModels(status.codexModels, status.model, status.effort);
  } else if (codexEnabled) {
    const picker = $('codex-model');
    picker.replaceChildren(new Option(status.model, status.model));
    picker.value = status.model;
    showCodexEfforts(status.effort);
    $('codex-options').hidden = false;
  }
  const active = status.profiles?.find(item => item.id === status.activeId);
  const third = apiPresets.third.some(([key]) => key === active?.preset);
  showCloudSource(!cloudEnabled || codexEnabled ? 'codex' : third ? 'third' : 'official');
  if (warning) cloudMessage(warning, true);
  $('auto-ask').disabled = !cloudEnabled;
  $('auto-ask').checked = false;
  const hint = $('answer-empty')?.querySelector('p');
  if (hint) hint.textContent = cloudEnabled ? '点击「用这句提问」，或勾选自动提问。' : '当前仅在本机转写。可一键使用本机 Codex，或在设置中添加官方 API 和第三方服务。';
  updateCloudAction();
}

async function configureCloud(value) {
  const local = value?.useLocalConfig;
  if (value?.provider === 'codex' && !local && cloudState?.persistent) value.persistent = true;
  const source = cloudSource;
  const removeInactive = value?.removeId && value.removeId !== cloudState.activeId;
  setCloudBusy(true);
  if (value?.signIn) {
    $('codex-login-cancel').hidden = false;
    cloudMessage('正在连接面试专用 Codex，首次登录请在浏览器完成 ChatGPT 授权。');
  }
  if (local) {
    $('codex-connect').textContent = '正在读取 Codex…';
    cloudMessage('正在读取本机 Codex 的登录状态、模型和推理强度…');
  }
  try {
    const status = await window.workbench.configureCloud(value);
    if (removeInactive) cloudState = status;
    else {
      $('stop-answer').onclick();
      renderCloud(status);
    }
    if (value?.removeId) {
      showCloudSource(source);
      toast('已删除选中的配置');
    } else if (local) toast('已连接 ' + $('cloud-status').textContent + '。提问时使用 ChatGPT 账号额度，自动回答尚未开启。');
    else toast(status.enabled ? '已启用 ' + activeService + '，自动回答尚未开启' : '已停用回答，当前仅本机转写');
  } catch (error) {
    cloudMessage(error.message, true);
    if (local) toast(error.message);
  } finally {
    $('codex-connect').textContent = '一键使用本机 Codex';
    $('codex-login-cancel').hidden = true;
    setCloudBusy(false);
  }
}

if (standalone) {
  $('conversation-enabled').onchange = () => {
    conversationOptOut = !$('conversation-enabled').checked;
    return resetConversation(!conversationOptOut);
  };
  $('conversation-clear').onclick = () => resetConversation(true);
  $('cloud-action').onclick = openCloudSettings;
  $('codex-connect').onclick = $('codex-use-local').onclick = () => configureCloud({ provider: 'codex', useLocalConfig: true });
  for (const source of ['codex', 'official', 'third']) {
    $('source-' + source).onclick = () => { if (cloudSource !== source) showCloudSource(source); };
  }
  $('codex-persistent').onclick = () => configureCloud({ provider: 'codex', persistent: true, signIn: true });
  $('codex-login-cancel').onclick = () => window.workbench.cancelInterviewLogin();
  $('codex-refresh').onclick = refreshCodexModels;
  $('codex-fast').onclick = () => configureCloud({ provider: 'codex', model: cloudState.model, effort: 'low' });
  $('codex-model').onchange = () => showCodexEfforts();
  $('cloud-clear').onclick = () => configureCloud(null);
  $('cloud-add').onclick = () => showApiProfile();
  $('cloud-profiles').onchange = () => showApiProfile(cloudState.profiles.find(item => item.id === $('cloud-profiles').value));
  $('cloud-delete').onclick = () => {
    if (window.confirm('删除所选配置及其密钥？如果正在使用该配置，将同时停用回答。')) {
      return configureCloud({ removeId: $('cloud-profiles').value });
    }
  };
  $('cloud-preset').onchange = () => showApiProfile(undefined, $('cloud-preset').value);
  $('cloud-url').onchange = () => {
    $('cloud-key').value = $('cloud-headers').value = $('cloud-extra').value = '';
    $('cloud-key').placeholder = '地址变更后请重新输入密钥';
  };
  $('cloud-form').onsubmit = event => {
    event.preventDefault();
    if (cloudSource === 'codex') {
      return configureCloud({ provider: 'codex', model: $('codex-model').value, effort: $('codex-effort').value });
    }
    return configureCloud({
      id: $('cloud-profiles').value, preset: $('cloud-preset').value, name: $('cloud-name').value.trim(),
      baseUrl: $('cloud-url').value.trim(), apiKey: $('cloud-key').value.trim(), model: $('cloud-model').value.trim(),
      headers: $('cloud-headers').value.trim() || undefined, extraBody: $('cloud-extra').value.trim() || undefined,
      remember: $('cloud-remember').checked,
    });
  };
}
$('auto-ask').onchange = () => {
  config.practice.autoAsk = $('auto-ask').checked;
  if (standalone) {
    resetAutomaticQuestions();
    runNextQuestion();
    updateCloudAction();
    if ($('auto-ask').checked && codexEnabled) window.workbench.warmCloud().catch(error => toast(error.message));
    if ($('auto-ask').checked && automaticDual() && !conversationId && !conversationOptOut) return resetConversation(true);
  }
};
$('stop-answer').onclick = () => {
  if (standalone) resetAutomaticQuestions();
  questionQueue = [];
  window.workbench.stopAnswer().catch(error => toast(error.message));
  const stopped = { type: 'cancelled', message: '已停止生成' };
  if (currentAnswer) finishCard(currentAnswer.id, stopped);
  for (const id of automaticAnswers.keys()) finishCard(id, stopped);
};
$('system-prompt').oninput = () => {
  customSystemPrompt = $('system-prompt').value;
  $('skills-result').textContent = '有未保存的更改';
};
$('asr-hotwords').oninput = () => { $('skills-result').textContent = '有未保存的更改'; };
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
    const practice = await window.workbench.saveAnswerSkill({
      answerSkill: document.querySelector('input[name="answer-skill"]:checked').value,
      systemPrompt: customSystemPrompt,
      hotwords: $('asr-hotwords').value,
      autoAsk: $('auto-ask').checked,
    });
    config.asr.hotwords = $('asr-hotwords').value = practice.hotwords;
    updateAnswerStyle(practice);
    $('skills-result').textContent = '已保存，将用于后续识别和回答';
  } catch (error) { $('skills-result').textContent = error.message; toast(error.message); }
  finally { button.disabled = false; }
};
async function enterCampusWorkspace() {
  try {
    const result = await window.workbench.getConfig();
    if (!answerSkills.length) {
      answerSkills = result.answerSkills;
      buildLanguageOptions(result.interviewLanguages);
      buildSkillOptions();
    }
    updateConfig(result.config);
    showBusiness(result.business);
    if (standalone) {
      renderCloud(result.cloud, result.cloudWarning);
      await window.MaterialsUI.init();
      if (result.cloudWarning) toast(result.cloudWarning);
    } else window.KnowledgeUI.init();
    devReload = result.devReload;
    $('version').textContent = (devReload ? '热重载 · ' : '') + `v${result.version}`;
    $('support-contact').textContent = result.supportContact || '请向校内试用组织者获取';
    if (result.update) showUpdateStatus(result.update);
    privacyToggle.checked = result.windowPrivacy;
    privacyToggle.disabled = false;
    if (devReload) {
      const previous = window.sessionStorage.getItem('sidebar-view');
      const tab = Array.from(document.querySelectorAll('#sidebar nav [data-view]:not([hidden])'))
        .find(button => button.dataset.view === previous);
      if (tab && previous !== 'workspace') {
        tab.click();
        return refreshWorkspaceServices();
      }
    }
    return openWorkspace(false);
  } catch (error) {
    showView('campus-access');
    $('campus-form').hidden = true;
    $('campus-restore').hidden = false;
    $('campus-restore-status').textContent = `工作台加载失败：${error.message}`;
    $('campus-restore-retry').hidden = false;
  }
}
if (standalone) {
  $('campus-restore-retry').onclick = enterCampusWorkspace;
  void enterCampusWorkspace();
} else restoreCampusAccess().catch(error => openCampusAccess(error));
