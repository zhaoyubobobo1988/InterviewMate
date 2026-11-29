const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const JSZip = require('jszip');

const hash = value => createHash('sha256').update(value).digest('hex');

async function writeRecordFile(destination, data) {
  const staged = destination + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(staged, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(staged, destination);
  } finally { await fs.rm(staged, { force: true }); }
}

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

  enqueue(work) {
    const task = this.writes.then(work);
    this.writes = task.catch(() => {});
    return task;
  }

  update(account, change) {
    return this.enqueue(async () => {
      const folder = this.folder(account);
      const records = await this.read(folder);
      const value = await change(records, folder);
      if (value === undefined) return;
      await fs.mkdir(folder, { recursive: true });
      await writeRecordFile(path.join(folder, 'records.json'), JSON.stringify(records));
      return value;
    });
  }

  async storageBytes(account) {
    await this.writes;
    const folder = this.folder(account);
    let files;
    try { files = await fs.readdir(folder, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
    let bytes = 0;
    for (const file of files) {
      if (!file.isFile() || (file.name !== 'records.json' && !file.name.endsWith('.wav'))) continue;
      try { bytes += (await fs.stat(path.join(folder, file.name))).size; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return bytes;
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
      record.elapsedSeconds = settlement.elapsed_seconds;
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
        await writeRecordFile(this.audioFile(folder, scene, question.id), wav);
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

  export(account, id, destination) {
    return this.enqueue(async () => {
      const folder = this.folder(account);
      const record = (await this.read(folder)).find(entry => entry.id === id);
      if (!record) throw new Error('找不到该面试记录');
      const zip = new JSZip();
      const elapsed = record.elapsedSeconds ?? (record.endedAt
        ? Math.max(0, Math.floor((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000)) : null);
      const sections = ['# 面试记录', '开场 ' + record.startedAt,
        '时长 ' + (elapsed === null ? '待确认' : elapsed + ' 秒'),
        '扣时 ' + (record.chargedSeconds === undefined ? '待确认' : record.chargedSeconds + ' 秒')];
      for (const [index, question] of record.questions.entries()) {
        const number = 'Q' + String(index + 1).padStart(3, '0');
        sections.push('## ' + number, question.text || '录音片段', question.answer || '暂无回答');
        if (!question.hasAudio) continue;
        const file = this.audioFile(folder, id, question.id);
        try { await fs.access(file); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          sections.push('本题录音缺失');
          continue;
        }
        const name = 'audio/' + number + '.wav';
        zip.file(name, Readable.from((async function* () { yield* createReadStream(file); })()));
        sections.push('[本题录音](' + name + ')');
      }
      zip.file('面试记录.md', sections.join('\n\n') + '\n');
      const staged = destination + '.' + randomUUID() + '.tmp';
      try {
        await pipeline(zip.generateNodeStream({ streamFiles: true }), createWriteStream(staged, { flags: 'wx', mode: 0o600 }));
        await fs.rename(staged, destination);
        return destination;
      } finally { await fs.rm(staged, { force: true }); }
    });
  }
}

module.exports = { InterviewRecords };
