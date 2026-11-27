const assert = require('node:assert/strict');
const { once } = require('node:events');
const { app } = require('electron');

async function runInterview() {
  const api = window.workbench;
  const locked = await api.getConfig().then(() => false, error => error.message.includes('请先登录'));
  const baseUrl = await api.getCampusConnection();
  const demoLabeled = document.title.includes('本机 HTTPS 演示');
  const addressLocked = await api.saveCampusConnection('https://127.0.0.1:1/v1').then(
    () => false, error => error.message.includes('自动分配的服务地址'));
  const login = await api.loginAccount({ username: '演示', password: 'demo-pass' });
  if (login.error) throw new Error(login.error.message);
  const hasOldKey = (await api.getConfig()).config.asr.hasKey;
  const ready = await api.getServiceStatus();
  const started = await api.startInterview();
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
  const result = await api.endInterview();
  const ledger = await api.listLedger(0);
  const { entries } = await api.listInterviewRecords();
  const history = entries[0];
  const wav = await api.getInterviewAudio(history.id, id);
  return { locked, baseUrl, demoLabeled, addressLocked, login, hasOldKey, ready, started, transcription, deltas, result, ledger, history, wavSize: wav.byteLength };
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
      assert.equal(result.addressLocked, true);
      assert.equal(result.hasOldKey, false);
      assert.equal(result.login.business.balance.gift_seconds, 300);
      assert.deepEqual(result.ready, { asr: true, answer: true });
      assert(result.started.interview?.interview_session_id);
      assert.match(result.transcription.text, /项目/);
      assert.equal(result.deltas.length, 2);
      assert.equal(result.result.settlement.charged_seconds, 2);
      assert.equal(result.result.balance.gift_seconds, 298);
      assert.equal(result.ledger.entries[0].entry_kind, 'usage');
      assert.equal(result.history.chargedSeconds, 2);
      assert.match(result.history.questions[0].answer, /项目目标/);
      assert(result.wavSize > 44);

      const reloaded = once(window.webContents, 'did-finish-load');
      await window.webContents.executeJavaScript('void window.workbench.logoutAccount()');
      await reloaded;
      const registered = await window.webContents.executeJavaScript(
        'window.workbench.registerAccount({ username: "联调新号", password: "demo-pass" })');
      assert.equal(registered.error, undefined);
      assert.equal(registered.business.username, '联调新号');
      assert.equal(registered.business.balance.gift_seconds, 0);
      console.log('PASS: Windows 启动本机 HTTPS、替换失效地址、TLS 登录、健康检查、开场、WAV 转写、SSE 回答、结算和零余额注册。');
      app.quit();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});

require('./src/main.cjs');
