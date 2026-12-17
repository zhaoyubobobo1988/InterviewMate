// Native smoke test of a published DMG on a disposable GitHub-hosted Mac.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { startLocalHttpsDemo } = require('./local-https.cjs');

const temp = process.env.RUNNER_TEMP;
const profile = path.join(os.homedir(), 'Library/Application Support/InterviewMate/campus-connection.json');

async function launch(name, check) {
  const exe = path.join(temp, 'InterviewMate.app/Contents/MacOS/InterviewMate');
  const child = spawn(exe, [
    '--user-data-dir=' + path.join(temp, name), '--use-mock-keychain',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  child.stderr.setEncoding('utf8').on('data', data => { log += data; });
  try {
    for (let i = 0; i < 150; i++) {
      assert(child.exitCode === null && !child.signalCode, 'App exited during ' + name);
      if (await check(log)) return;
      await delay(200);
    }
    throw new Error('Timed out waiting for ' + name);
  } finally {
    // The unconfigured app stays in a native modal until it is dismissed.
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
}

async function signIn(log) {
  const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1];
  if (!port) return false;
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = pages.find(p => p.type === 'page' && p.url === 'workbench://app/index.html');
  if (!page) return false;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const signal = AbortSignal.timeout(20000);
  try {
    await once(ws, 'open', { signal });
    const response = once(ws, 'message', { signal });
    ws.send(JSON.stringify({
      id: 1, method: 'Runtime.evaluate',
      params: { awaitPromise: true, returnByValue: true, expression: `(async () => {
        const api = window.workbench;
        if (document.readyState !== 'complete' || !api) return null;
        const hidden = !('getCampusConnection' in api || 'saveCampusConnection' in api)
          && !document.querySelector('#campus-connection, #asr-url, #asr-key');
        const login = await api.loginAccount({username: '演示', password: 'demo-pass'});
        const state = await api.getConfig();
        const clean = !('baseUrl' in state.config.asr || 'apiKey' in state.config.asr)
          && !JSON.stringify([login, state]).includes('127.0.0.1');
        return { hidden, clean, version: state.version, gift: login.business.balance.gift_seconds };
      })()` },
    }));
    const { result } = JSON.parse((await response)[0].data);
    assert(result && !result.exceptionDetails, 'Packaged app login failed');
    if (result.result.value === null) return false;
    assert.deepEqual(result.result.value, {
      hidden: true, clean: true, version: process.env.APP_VERSION, gift: 300,
    });
    return true;
  } finally {
    ws.close();
  }
}

async function main() {
  assert(process.platform === 'darwin' && process.env.RUNNER_ENVIRONMENT === 'github-hosted');
  assert(!existsSync(profile), 'Refusing to overwrite an external configuration');
  await launch('first-run', async () => existsSync(profile) && (await fs.stat(profile)).size > 0);
  assert(JSON.stringify(JSON.parse(await fs.readFile(profile, 'utf8'))) === '{"baseUrl":""}',
    'Expected an empty connection template');
  assert.equal((await fs.stat(profile)).mode & 0o777, 0o600);
  console.log('PASS: first launch created a private, blank connection file');
  const demo = await startLocalHttpsDemo(temp);
  try {
    await fs.writeFile(profile, JSON.stringify(demo.profile));
    await launch('configured', signIn);
    console.log('PASS: native release, external HTTPS login, no service address returned');
  } finally {
    await demo.close();
    await fs.unlink(profile);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
