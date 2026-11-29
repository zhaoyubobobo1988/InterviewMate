const assert = require('node:assert/strict');
const { once } = require('node:events');
const { app } = require('electron');

async function runInterview() {
  const api = window.workbench;
  const locked = await api.getConfig().then(() => false, error => error.message.includes('请先登录'));
  const baseUrl = await api.getCampusConnection();
  const demoLabeled = document.title.includes('本机 HTTPS 演示');
  const managedConnection = !document.querySelector('#campus-connection, #asr-url, #asr-model, #asr-key, #silence, #threshold')
    && !['saveCampusConnection', 'saveConfig', 'resetConfig'].some(name => name in api);
  const login = await api.loginAccount({ username: '演示', password: 'demo-pass' });
  if (login.error) throw new Error(login.error.message);
  await restoreCampusAccess();
  const accountShortcut = document.getElementById('sidebar-quota-trigger');
  const quotaPopover = document.getElementById('sidebar-quota-popover');
  const [wordmarkFont] = await document.fonts.load('24px Aubrey', 'InterviewMate');
  const sidebarReady = accountShortcut.getClientRects().length > 0 && document.getElementById('sidebar-username').textContent === '演示'
    && accountShortcut.interestForElement === quotaPopover && wordmarkFont?.status === 'loaded'
    && document.getElementById('sidebar-quota').textContent.trim() === '' && !quotaPopover.matches(':popover-open');
  accountShortcut.click();
  const sidebarOverview = quotaPopover.matches(':popover-open') && !document.getElementById('workspace').hidden
    && document.getElementById('quota-popover-total').textContent === '5 分 0 秒'
    && document.getElementById('quota-popover-gift').textContent === '5 分 0 秒'
    && document.getElementById('quota-popover-paid').textContent === '0 秒'
    && quotaPopover.contains(document.getElementById('sidebar-logout'));
  document.getElementById('quota-popover-details').click();
  const sidebarLedger = !document.getElementById('entitlements').hidden && !quotaPopover.matches(':popover-open');
  await document.querySelector('[data-view="skills"]').onclick();
  const skillsForm = document.getElementById('skills-form');
  const hotwords = document.getElementById('asr-hotwords');
  const draft = document.getElementById('skill-custom');
  draft.checked = true;
  draft.onchange();
  hotwords.value = 'PLC，plc\n滚珠丝杠';
  await skillsForm.onsubmit(new Event('submit'));
  const saved = (await api.getConfig()).config;
  const savedPreferences = skillsForm.contains(hotwords) && hotwords.value === 'PLC\n滚珠丝杠'
    && saved.asr.hotwords === hotwords.value && saved.practice.answerSkill === 'custom';
  await document.querySelector('[data-view="workspace"]').onclick();
  const startButton = document.getElementById('capture');
  const startLabel = document.getElementById('capture-label');
  const endButton = document.getElementById('interview-end');
  const startButtons = Array.from(document.querySelectorAll('#workspace button'))
    .filter(button => button.textContent.trim() === '开始面试');
  const workspaceReady = startButtons.length === 1 && startButtons[0] === startButton
    && startButton.getClientRects().length > 0 && !startButton.disabled;
  const hasHome = Boolean(document.querySelector('#home, [data-view="home"]'));
  const hasOldKey = (await api.getConfig()).config.asr.hasKey;
  const ready = await api.getServiceStatus();
  window.AudioCapture = class extends window.AudioCapture { async start() {} };
  await startButton.onclick();
  const captureStarted = !startButton.disabled && startLabel.textContent === '暂停采音'
    && startButton.classList.contains('secondary') && endButton.matches('.capture-bar > .primary')
    && endButton.textContent === '结束面试' && endButton.getClientRects().length > 0 && !endButton.disabled;
  const started = (await api.getConfig()).business;
  const sidebarLogoutDisabled = document.getElementById('sidebar-logout').disabled;
  const id = 'https-demo-question';
  const pcm = new Int16Array(16000).buffer;
  const transcription = await api.transcribe(pcm, { id });
  const deltas = [];
  let unsubscribe;
  const done = new Promise((resolve, reject) => {
    unsubscribe = api.onAnswer(event => {
      if (event.id !== id) return;
      if (event.type === 'delta') deltas.push(event.delta);
      if (event.type === 'done') resolve();
      if (event.type === 'error' || event.type === 'cancelled') reject(new Error(event.message || '回答失败'));
    });
  });
  try {
    await api.ask(transcription.text, { id, requestId: transcription.requestId });
    await done;
  } finally { unsubscribe(); }
  await endButton.onclick();
  const result = (await api.getConfig()).business;
  const captureReset = !startButton.disabled && startLabel.textContent === '开始面试' && endButton.hidden;
  const settledOverview = document.getElementById('quota-popover-total').textContent;
  const ledger = await api.listLedger(0);
  const { entries } = await api.listInterviewRecords();
  const history = await api.getInterviewRecord(entries[0].id);
  const wav = await api.getInterviewAudio(history.id, id);
  await document.querySelector('[data-view="interview-history"]').onclick();
  const tree = document.getElementById('history-list');
  const detail = document.getElementById('history-detail');
  const session = tree.querySelector('button[aria-expanded="true"]');
  const questions = document.getElementById(session.getAttribute('aria-controls'));
  const historyExpanded = questions.querySelector('button[aria-current="true"]').textContent === transcription.text
    && document.getElementById('history-session-id').textContent === history.id
    && document.getElementById('history-answer').textContent.includes('项目目标')
    && tree.getBoundingClientRect().right < detail.getBoundingClientRect().left;
  await session.onclick();
  const historyCollapsed = !session.closest('[hidden]') && questions.hidden && detail.hidden;
  await session.onclick();
  const historyReopened = !questions.hidden && !detail.hidden;
  return { locked, baseUrl, demoLabeled, managedConnection, savedPreferences, login, sidebarReady, sidebarOverview,
    sidebarLedger, workspaceReady, hasHome, hasOldKey, ready, captureStarted, started, sidebarLogoutDisabled, transcription, deltas, result, captureReset,
    settledOverview, ledger, history, wavSize: wav.byteLength, historyExpanded, historyCollapsed, historyReopened };
}

app.once('browser-window-created', (_event, window) => {
  window.show = () => {};
  window.webContents.once('did-finish-load', async () => {
    try {
      const result = await window.webContents.executeJavaScript('(' + runInterview.toString() + ')()');
      assert.equal(result.locked, true);
      assert.match(result.baseUrl, /^https:\/\/127\.0\.0\.1:\d+\/v1$/);
      assert.notEqual(result.baseUrl, 'https://127.0.0.1:1/v1');
      assert.equal(result.demoLabeled, true);
      assert.equal(result.managedConnection, true);
      assert.equal(result.savedPreferences, true);
      assert.equal(result.sidebarReady, true);
      assert.equal(result.sidebarOverview, true);
      assert.equal(result.sidebarLedger, true);
      assert.equal(result.hasOldKey, false);
      assert.equal(result.login.business.balance.gift_seconds, 300);
      assert.equal(result.workspaceReady, true);
      assert.equal(result.hasHome, false);
      assert.deepEqual(result.ready, { asr: true, answer: true });
      assert.equal(result.captureStarted, true);
      assert(result.started.interview?.interview_session_id);
      assert.equal(result.sidebarLogoutDisabled, true);
      assert.match(result.transcription.text, /项目/);
      assert.equal(result.deltas.length, 2);
      assert.equal(result.result.settlement.charged_seconds, 2);
      assert.equal(result.result.balance.gift_seconds, 298);
      assert.equal(result.captureReset, true);
      assert.equal(result.settledOverview, '4 分 58 秒');
      assert.equal(result.ledger.entries[0].entry_kind, 'usage');
      assert.equal(result.history.chargedSeconds, 2);
      assert.match(result.history.questions[0].transcript, /项目/);
      assert.match(result.history.questions[0].answer, /项目目标/);
      assert(result.wavSize > 44);
      assert.equal(result.historyExpanded, true);
      assert.equal(result.historyCollapsed, true);
      assert.equal(result.historyReopened, true);

      const accountMenuOpened = await window.webContents.executeJavaScript(`
        document.getElementById('sidebar-toggle').click();
        document.getElementById('sidebar-account-trigger').click();
        document.getElementById('sidebar-quota-popover').matches(':popover-open')
          && document.getElementById('quota-popover-total').textContent === '4 分 58 秒'
          && !document.getElementById('sidebar-logout').disabled
      `);
      assert.equal(accountMenuOpened, true);
      const reloaded = once(window.webContents, 'did-finish-load');
      await window.webContents.executeJavaScript("document.getElementById('sidebar-logout').click()");
      await reloaded;
      const loggedOut = await window.webContents.executeJavaScript(`
        restoreCampusAccess().then(() => document.getElementById('sidebar').hidden
          && !document.getElementById('campus-form').hidden)
      `);
      assert.equal(loggedOut, true);
      const registered = await window.webContents.executeJavaScript(
        'window.workbench.registerAccount({ username: "联调新号", password: "demo-pass" })');
      assert.equal(registered.error, undefined);
      assert.equal(registered.business.username, '联调新号');
      assert.equal(registered.business.balance.gift_seconds, 0);
      const zeroBalance = await window.webContents.executeJavaScript(`
        restoreCampusAccess().then(() => {
          const start = document.getElementById('capture');
          const notice = document.getElementById('interview-notice');
          return {
            startDisabled: start.getClientRects().length > 0 && start.disabled,
            notice: notice.hidden ? '' : notice.textContent,
            sidebarTime: document.getElementById('quota-popover-total').textContent,
          };
        })
      `);
      assert.equal(zeroBalance.startDisabled, true);
      assert.match(zeroBalance.notice, /没有可用时长/);
      assert.equal(zeroBalance.sidebarTime, '0 秒');
      console.log('PASS: 本机 HTTPS 登录、额度与退出登录共用弹卡、偏好保存、一键开场、转写、回答及结算。');
      app.quit();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});

require('./src/main.cjs');
