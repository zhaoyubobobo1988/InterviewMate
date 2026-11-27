const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const hash = value => createHash('sha256').update(value).digest('hex');

class InterviewRecords {
  constructor(root) {
    this.root = root;
    this.writes = Promise.resolve();
  }

  folder({ baseUrl, username }) {
    return path.join(this.root, hash(JSON.stringify([baseUrl, username])));
  }

  async read(folder) {
    try { return JSON.parse(await fs.readFile(path.join(folder, 'records.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }

  async snapshot(account) {
    await this.writes;
    return this.read(this.folder(account));
  }

  async get(account, id) {
    const record = (await this.snapshot(account)).find(entry => entry.id === id);
    if (!record) throw new Error('找不到该面试记录');
    return record;
  }

  update(account, change) {
    const task = this.writes.then(async () => {
      const folder = this.folder(account);
      const records = await this.read(folder);
      const value = await change(records, folder);
      if (value === undefined) return;
      await fs.mkdir(folder, { recursive: true });
      const staged = path.join(folder, 'records.json.tmp');
      await fs.writeFile(staged, JSON.stringify(records), { mode: 0o600 });
      await fs.rename(staged, path.join(folder, 'records.json'));
      return value;
    });
    this.writes = task.catch(() => {});
    return task;
  }

  begin(account, session) {
    const id = session.interview_session_id;
    return this.update(account, records => {
      if (records.some(record => record.id === id)) return;
      records.unshift({ id, startedAt: session.started_at || new Date().toISOString(), questions: [] });
      return true;
    });
  }

  finish(account, settlement) {
    return this.update(account, records => {
      const record = records.find(entry => entry.id === settlement.interview_session_id);
      if (!record) return;
      record.endedAt = settlement.ended_at;
      record.chargedSeconds = settlement.charged_seconds;
      return true;
    });
  }

  updateQuestion(account, scene, question, wav) {
    return this.update(account, async (records, folder) => {
      const record = records.find(entry => entry.id === scene);
      if (!record) return;
      const existing = record.questions.find(entry => entry.id === question.id);
      if (wav) {
        await fs.writeFile(this.audioFile(folder, scene, question.id), wav, { mode: 0o600 });
        question = { ...question, hasAudio: true };
      }
      if (existing) Object.assign(existing, question);
      else record.questions.push(question);
      return true;
    });
  }

  audioFile(folder, scene, questionId) {
    return path.join(folder, hash(JSON.stringify([scene, questionId])) + '.wav');
  }

  async audio(account, scene, questionId) {
    const record = await this.get(account, scene);
    if (!record.questions.some(entry => entry.id === questionId && entry.hasAudio)) throw new Error('本题没有录音');
    return fs.readFile(this.audioFile(this.folder(account), scene, questionId));
  }

  async remove(account, id) {
    const removed = await this.update(account, records => {
      const index = records.findIndex(entry => entry.id === id);
      if (index < 0) return;
      return records.splice(index, 1)[0];
    });
    if (!removed) return false;
    const folder = this.folder(account);
    for (const question of removed.questions.filter(entry => entry.hasAudio)) {
      await fs.rm(this.audioFile(folder, id, question.id), { force: true });
    }
    return true;
  }

  async export(account, id, destination) {
    const record = await this.get(account, id);
    const target = await fs.mkdtemp(path.join(destination, 'InterviewMate-'));
    const sections = ['# 面试记录', '开场 ' + record.startedAt, '扣时 ' + (record.chargedSeconds ?? '待确认')];
    for (const [index, question] of record.questions.entries()) {
      sections.push('## ' + (index + 1) + '. ' + question.text, question.answer || '暂无回答');
      if (question.hasAudio) {
        const name = String(index + 1).padStart(3, '0') + '.wav';
        await fs.copyFile(this.audioFile(this.folder(account), id, question.id), path.join(target, name));
        sections.push('[本题录音](' + name + ')');
      }
    }
    await fs.writeFile(path.join(target, '面试记录.md'), sections.join('\n\n') + '\n');
    return target;
  }
}

module.exports = { InterviewRecords };
