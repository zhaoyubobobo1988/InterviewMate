const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { saveConfig } = require('./core.cjs');

function accountKey(account, demoMode) {
  return createHash('sha256').update(JSON.stringify([demoMode ? 'local-demo' : account.baseUrl, account.username])).digest('hex');
}

class AccountPreferences {
  constructor(file) {
    this.file = file;
    this.writes = Promise.resolve();
  }

  async read() {
    try { return JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  }

  async load(key, legacy, defaults) {
    await this.writes;
    const profiles = await this.read();
    if (Object.hasOwn(profiles, key)) return profiles[key];
    const initial = Object.keys(profiles).length ? defaults : legacy;
    await this.save(key, initial);
    return initial;
  }

  save(key, preferences) {
    const task = this.writes.then(async () => {
      const profiles = await this.read();
      profiles[key] = { ...profiles[key], ...preferences };
      await saveConfig(this.file, profiles);
    });
    this.writes = task.catch(() => {});
    return task;
  }
}

module.exports = { AccountPreferences, accountKey };
