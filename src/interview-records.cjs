const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const JSZip = require('jszip');
const { INTERVIEW_LANGUAGES } = require('./interview-languages.cjs');
const { InterviewRecordDatabase } = require('./interview-record-db.cjs');

const DATABASE = 'history.sqlite';
const LOCAL_PROFILE = Object.freeze({ local: true });
const AUDIO_FILE = /^[a-f0-9]{64}\.wav$/;
const AUDIO_TEMP = /^[a-f0-9]{64}\.wav\.[a-f0-9-]{36}\.tmp$/;
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const audioName = (scene, question) => hash([scene, question]) + '.wav';

function audioLocation(folder, scene, question, file) {
  if (!file) return null;
  if (file !== audioName(scene, question)) throw new Error('面试录音索引无效');
  return path.join(folder, file);
}

async function fileInfo(file) {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile()) throw new Error('本地历史文件路径异常');
    return info;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function writeWav(destination, wav) {
  const staged = destination + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(staged, wav, { flag: 'wx', mode: 0o600 });
    await fs.rename(staged, destination);
  } finally { await fs.rm(staged, { force: true }); }
}

async function importLegacy(root, staged, account, db) {
  const source = path.join(root, hash([account.baseUrl, account.username]));
  let records;
  try { records = JSON.parse(await fs.readFile(path.join(source, 'records.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  if (!Array.isArray(records)) throw new Error('旧面试记录格式无效');

  const registered = Date.parse(account.createdAt);
  const eligible = [];
  for (const record of records) {
    // 旧目录按用户名分组。更早的场次可能属于已注销的同名账号。
    const started = Date.parse(record?.startedAt);
    if (!(started > registered)) continue;
    if (typeof record.id !== 'string' || !record.id || !Array.isArray(record.questions)) {
      throw new Error('旧面试场次格式无效');
    }
    const questions = [];
    for (const question of record.questions) {
      if (typeof question?.id !== 'string' || !question.id) throw new Error('旧面试题目格式无效');
      let audio;
      if (question.hasAudio) {
        const name = audioName(record.id, question.id);
        const oldWav = path.join(source, name);
        const info = await fileInfo(oldWav);
        audio = { path: name, bytes: info?.size };
        if (info) {
          const destination = path.join(staged, name);
          await fs.copyFile(oldWav, destination);
          if ((await fs.stat(destination)).size !== info.size) throw new Error('旧录音复制校验失败');
        }
      }
      questions.push({ question, audio });
    }
    eligible.push({ record, startedAt: new Date(started).toISOString(), questions });
  }
  db.transaction(() => {
    for (const { record, startedAt, questions } of eligible) {
      if (!db.begin(record.id, startedAt)) throw new Error('旧面试场次编号重复');
      db.finish(record.id, record);
      for (const { question, audio } of questions) db.saveQuestion(record.id, question, audio);
    }
    const rows = db.list();
    const questionCount = eligible.reduce((count, entry) => count + entry.questions.length, 0);
    if (rows.length !== eligible.length || rows.reduce((count, entry) => count + entry.questionCount, 0) !== questionCount) {
      throw new Error('旧面试记录导入校验失败');
    }
  });
  return eligible.length !== records.length ? '部分旧记录无法确认归属，已保留在原目录备份。' : '';
}

// Use the original two-channel ASR, never an edited question or a suggested answer.
function dialogueMarkdown(record) {
  if (!record.endedAt) throw new Error('请在面试结束后导出问答');
  const rounds = [];
  for (const { presentation, transcript } of record.questions) {
    const speaker = presentation?.speaker;
    if (speaker !== 'interviewer' && speaker !== 'candidate') continue;
    const previous = rounds.at(-1);
    if (!previous || (speaker === 'interviewer' && previous.candidate.length)) {
      rounds.push({ interviewer: [], candidate: [] });
    }
    rounds.at(-1)[speaker].push(transcript?.trim() || '（未识别到文字）');
  }
  if (!rounds.length) throw new Error('本场没有可导出的双路发言');
  const lines = ['# 面试问答'];
  let number = 0;
  for (const { interviewer, candidate } of rounds) {
    if (!interviewer.length) {
      lines.push('## 我的开场发言', ...candidate);
      continue;
    }
    lines.push('## 第 ' + ++number + ' 轮', '**面试官**', ...interviewer, '**我的回答**',
      ...(candidate.length ? candidate : ['（未记录到回答）']));
  }
  return lines.join('\n\n') + '\n';
}

class InterviewRecords {
  constructor(root) {
    this.root = path.resolve(root);
    this.writes = Promise.resolve();
    this.prepared = new Map();
  }

  folder(account) {
    if (account === LOCAL_PROFILE) return path.join(this.root, 'local');
    const { baseUrl, userId } = account;
    if (!userId) throw new Error('缺少校内账号标识，无法访问本机记录');
    return path.join(this.root, hash([baseUrl, userId]));
  }

  enqueue(work) {
    const task = this.writes.then(work);
    this.writes = task.catch(() => {});
    return task;
  }

  drain() { return this.writes; }

  async prepare(folder, account) {
    await fs.mkdir(this.root, { recursive: true });
    const prefix = '.' + path.basename(folder) + '-';
    const entries = await fs.readdir(this.root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(entry.name.slice(prefix.length))) {
        await fs.rm(path.join(this.root, entry.name), { recursive: true, force: true });
      }
    }

    let warning = '';
    if (!await fileInfo(path.join(folder, DATABASE))) {
      if (entries.some(entry => entry.name === path.basename(folder))) {
        throw new Error('本机面试记录数据库缺失，请检查历史目录或备份');
      }
      const staged = await fs.mkdtemp(path.join(this.root, prefix));
      try {
        const db = new InterviewRecordDatabase(path.join(staged, DATABASE), { initialize: true });
        try { if (account !== LOCAL_PROFILE) warning = await importLegacy(this.root, staged, account, db); }
        finally { db.close(); }
        // 原 JSON 和 WAV 留在旧目录，完整导入才发布新目录。
        await fs.rename(staged, folder);
      } catch (error) {
        throw Object.assign(new Error('本机历史初始化未完成，原始文件已保留。请检查磁盘或备份后重新打开历史。' + error.message, {
          cause: error,
        }), { code: error.code, errcode: error.errcode });
      } finally { await fs.rm(staged, { recursive: true, force: true }); }
    }

    const db = new InterviewRecordDatabase(path.join(folder, DATABASE));
    let cleanupFailed = false;
    try {
      if (account === LOCAL_PROFILE) db.enableReviews();
      const indexed = db.audioPaths();
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile() || (!AUDIO_TEMP.test(entry.name) && !(AUDIO_FILE.test(entry.name) && !indexed.has(entry.name)))) continue;
        try { await fs.rm(path.join(folder, entry.name), { force: true }); }
        catch { cleanupFailed = true; }
      }
    } finally { db.close(); }
    if (cleanupFailed) warning = [warning, '部分孤立录音暂时无法清理，下次启动会重试。'].filter(Boolean).join(' ');
    this.prepared.set(folder, warning);
  }

  run(account, work) {
    return this.enqueue(async () => {
      const folder = this.folder(account);
      if (!this.prepared.has(folder)) await this.prepare(folder, account);
      const db = new InterviewRecordDatabase(path.join(folder, DATABASE));
      try { return await work(db, folder); }
      finally { db.close(); }
    });
  }

  list(account) {
    return this.run(account, async (db, folder) => {
      let storageBytes = 0;
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile() || (entry.name !== DATABASE && !AUDIO_FILE.test(entry.name))) continue;
        storageBytes += (await fileInfo(path.join(folder, entry.name)))?.size ?? 0;
      }
      return { entries: db.list(account === LOCAL_PROFILE), storageBytes, warning: this.prepared.get(folder) };
    });
  }

  get(account, id) {
    return this.run(account, db => {
      const record = db.get(id);
      if (account === LOCAL_PROFILE) {
        record.review = db.review(id);
        // The renderer never receives or chooses a native thread ID.
        if (db.thread(id)) record.chat = db.reviewChat(id);
      }
      record.questions = record.questions.map(({ audioPath, ...question }) => ({ ...question, hasAudio: Boolean(audioPath) }));
      return record;
    });
  }

  thread(id) { return this.run(LOCAL_PROFILE, db => db.thread(id)); }
  bindThread(id, data) { return this.run(LOCAL_PROFILE, db => db.bindThread(id, data)); }
  unbindThread(threadId) { return this.run(LOCAL_PROFILE, db => db.unbindThread(threadId)); }
  appendReview(id, threadId, question, answer) {
    return this.run(LOCAL_PROFILE, db => db.appendReview(id, threadId, question, answer));
  }

  saveReview(id, body) {
    return this.run(LOCAL_PROFILE, db => db.saveReview(id, body));
  }

  begin(account, session) {
    return this.run(account, db => db.begin(session.interview_session_id, new Date(session.started_at ?? Date.now()).toISOString()));
  }

  finish(account, settlement) {
    return this.run(account, db => db.finish(settlement.interview_session_id, {
      endedAt: settlement.ended_at, elapsedSeconds: settlement.elapsed_seconds, chargedSeconds: settlement.charged_seconds,
    }));
  }

  updateQuestion(account, scene, question, wav) {
    const recordedAt = wav && new Date().toISOString();
    return this.run(account, async (db, folder) => {
      let audio, destination;
      if (wav) {
        const name = audioName(scene, question.id);
        destination = path.join(folder, name);
        if (!db.audioPath(scene, question.id) || !await fileInfo(destination)) {
          audio = { path: name, recordedAt, bytes: wav.length };
        }
      }
      // 先提交可恢复的索引。写入中退出时，只有未发布的临时文件需要清理。
      const saved = db.saveQuestion(scene, question, audio);
      if (saved && audio) await writeWav(destination, wav);
      return saved;
    });
  }

  audio(account, scene, questionId) {
    return this.run(account, async (db, folder) => {
      const file = audioLocation(folder, scene, questionId, db.audioPath(scene, questionId));
      if (!file) throw new Error('本题没有录音');
      try { return await fs.readFile(file); }
      catch (error) {
        if (error.code === 'ENOENT') throw new Error('本题录音文件已缺失', { cause: error });
        throw error;
      }
    });
  }

  remove(account, id) {
    return this.run(account, async (db, folder) => {
      const files = db.remove(id);
      if (!files) return false;
      const results = await Promise.allSettled(files.map(async question => {
        await fs.rm(audioLocation(folder, id, question.id, question.audio_path), { force: true });
      }));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw new Error('文字记录已删除，部分录音暂时无法清理，下次启动会重试。', { cause: failure.reason });
      return true;
    });
  }

  export(account, id, destination) {
    return this.run(account, async (db, folder) => {
      const record = db.get(id);
      const zip = new JSZip();
      if (account === LOCAL_PROFILE) {
        const review = db.review(id);
        if (review) {
          const chat = db.reviewChat(id).map(({ question, answer }) => '\n\n## 我\n\n' + question + '\n\n## Codex\n\n' + answer);
          zip.file('面试复盘.md', review + chat.join('') + '\n');
        }
      }
      const elapsed = record.elapsedSeconds ?? (record.endedAt
        ? Math.max(0, Math.floor((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000)) : null);
      const sections = ['# 面试记录', '开场 ' + record.startedAt,
        '时长 ' + (elapsed === null ? '待确认' : elapsed + ' 秒')];
      if (account !== LOCAL_PROFILE) sections.push('扣时 ' + (record.chargedSeconds === undefined ? '待确认' : record.chargedSeconds + ' 秒'));
      for (const [index, question] of record.questions.entries()) {
        const number = 'Q' + String(index + 1).padStart(3, '0');
        const display = question.presentation;
        const role = display?.speaker === 'candidate' ? ' 候选人' : display?.speaker === 'interviewer' ? ' 面试官' : '';
        sections.push('## ' + number + role, question.text || '录音片段');
        if (display?.code) {
          const language = INTERVIEW_LANGUAGES.find(item => item.code === display.code);
          sections.push('作答语言 · ' + language.name + (display.chinese ? ' · 逐句中文对照' : ''));
        }
        const answer = question.answer || '暂无回答';
        if (display?.speaker !== 'candidate') sections.push(display?.chinese ? answer.replaceAll('\n', '  \n') : answer);
        const file = audioLocation(folder, id, question.id, question.audioPath);
        if (!file) continue;
        if (!await fileInfo(file)) {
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

module.exports = { InterviewRecords, LOCAL_PROFILE, dialogueMarkdown };
