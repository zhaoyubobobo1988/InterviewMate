const { readdirSync, statSync, watch } = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

// Only loaded by the standalone development launcher. Never watch recordings or model files.
module.exports = function watchLocalSource(window, busy) {
  const { webContents } = window;
  const root = path.join(__dirname, '..', 'src');
  const pending = new Set();
  // Windows can report an access-time change when a view loads its background.
  function version(file) {
    const stat = statSync(path.join(root, file), { throwIfNoEntry: false, bigint: true });
    return stat && stat.mtimeNs + ':' + stat.size;
  }
  const versions = new Map(readdirSync(root, { recursive: true }).map(file => [file, version(file)]));
  let timer, reload = false, restart = false;
  const watcher = watch(root, { recursive: true }, (_, file) => {
    if (!file || !/\.(?:css|html|js|svg|png|jpg|webp|ttf|cjs|ico)$/.test(file)) return;
    pending.add(file);
    clearTimeout(timer);
    timer = setTimeout(applyChanges, 200);
  });

  function applyChanges() {
    let styles = false;
    for (const file of pending) {
      const next = version(file);
      if (versions.get(file) === next) continue;
      versions.set(file, next);
      if (file.endsWith('.css')) styles = true;
      else if (file !== 'preload.cjs' && /\.(?:cjs|ico)$/.test(file)) restart = true;
      else reload = true;
    }
    pending.clear();
    if (styles) webContents.send('dev:reload-styles');
    if (!reload && !restart) return;
    // A page reload would drop the audio streams and pending model responses.
    if (busy()) {
      timer = setTimeout(applyChanges, 500);
      return;
    }
    if (restart) {
      app.relaunch();
      app.quit();
    } else {
      reload = false;
      webContents.reloadIgnoringCache();
    }
  }

  window.once('closed', () => {
    clearTimeout(timer);
    watcher.close();
  });
};
