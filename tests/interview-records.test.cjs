const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { InterviewRecords } = require('../src/interview-records.cjs');
const { InterviewRecordDatabase } = require('../src/interview-record-db.cjs');
const { pcmToWav } = require('../src/core.cjs');

const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const wavName = (scene, question) => hash([scene, question]) + '.wav';
const startedAt = '2026-11-29T02:10:00.000Z';
const wav = pcmToWav(Buffer.alloc(3200, 2));

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, 'interviewmate-history-'));
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(path.dirname(resolved), temp);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const root = path.join(directory, 'records');
  const account = {
    baseUrl: 'https://school.example/v1', username: 'student', userId: randomUUID(), createdAt: '2026-01-01T00:00:00Z',
  };
  return { directory, root, account, records: new InterviewRecords(root) };
}

test('v1 历史升级保留旧回答，双语展示和转写语种按题保存并可导出', async t => {
  const { directory, records, account } = await fixture(t);
  const session = { interview_session_id: 'mixed', started_at: startedAt };
  await records.begin(account, session);
  await records.updateQuestion(account, 'mixed', { id: 'old', answer: '旧回答' });
  const db = new InterviewRecordDatabase(path.join(records.folder(account), 'history.sqlite'));
  db.db.exec('ALTER TABLE questions DROP COLUMN asr_language; ALTER TABLE questions DROP COLUMN presentation; PRAGMA user_version=1;');
  db.close();

  const presentation = { code: 'ja', chinese: true, kinds: ['target', 'translation'] };
  await records.updateQuestion(account, 'mixed', { id: 'new', transcript: '怎么做？', asrLanguage: 'Chinese' });
  await records.updateQuestion(account, 'mixed', { id: 'new', presentation, answer: '再試行します。\n我会重试。', status: 'done' });
  const [old, current] = (await records.get(account, 'mixed')).questions;
  assert.equal(old.answer, '旧回答');
  assert.equal(old.presentation, undefined);
  assert.deepEqual(current.presentation, presentation);
  assert.equal(current.asrLanguage, 'Chinese');
  const file = await records.export(account, 'mixed', path.join(directory, 'mixed.zip'));
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  assert.match(await zip.file('面试记录.md').async('string'), /日语 · 逐句中文对照\n\n再試行します。  \n我会重试。/);
});

test('SQLite 初始化并按账号查询和统计，录音缺失时仍能导出整场问答', async t => {
  const { directory, account, records } = await fixture(t);
  const other = { ...account, userId: randomUUID() };
  const anotherService = { ...account, baseUrl: 'https://test.example/v1' };
  const scene = 'scene';
  assert.deepEqual((await records.list(account)).entries, []);
  const folder = records.folder(account);
  const initialFile = await fs.readFile(path.join(folder, 'history.sqlite'));
  assert.equal(initialFile.subarray(0, 15).toString(), 'SQLite format 3');
  await records.begin(account, { interview_session_id: scene, started_at: startedAt });
  await records.updateQuestion(account, scene, { id: 'first', text: '第一题', answer: '第一题回答' }, wav);
  await records.updateQuestion(account, scene, { id: 'second', text: '第二题', answer: '保留第二题回答' }, wav);
  await records.finish(account, { interview_session_id: scene, ended_at: '2026-11-29T02:10:12Z', elapsed_seconds: 12, charged_seconds: 12 });
  await fs.unlink(path.join(folder, wavName(scene, 'second')));

  const index = await fs.stat(path.join(folder, 'history.sqlite'));
  const { entries, storageBytes } = await records.list(account);
  assert.equal(storageBytes, index.size + wav.length);
  assert.equal(entries[0].questionCount, 2);
  assert.equal(entries[0].questions, undefined);
  assert.deepEqual((await records.list(other)).entries, []);
  assert.deepEqual((await records.list(anotherService)).entries, []);
  assert.deepEqual(await records.audio(account, scene, 'first'), wav);
  await assert.rejects(records.audio(account, scene, 'second'), /录音文件已缺失/);

  const destination = path.join(directory, 'session.zip');
  await assert.rejects(records.export(other, scene, destination), /找不到该面试记录/);
  assert.equal(await records.export(account, scene, destination), destination);
  const zip = await JSZip.loadAsync(await fs.readFile(destination));
  const markdown = await zip.file('面试记录.md').async('string');
  assert.match(markdown, /时长 12 秒/);
  assert.match(markdown, /## Q001[\s\S]*第一题回答[\s\S]*audio\/Q001\.wav/);
  assert.match(markdown, /## Q002[\s\S]*保留第二题回答[\s\S]*本题录音缺失/);
  assert.deepEqual(await zip.file('audio/Q001.wav').async('nodebuffer'), wav);
  assert.equal(zip.file('audio/Q002.wav'), null);

  assert.equal(await records.remove(account, scene), true);
  assert.equal(await records.remove(account, scene), false);
  await assert.rejects(fs.access(path.join(folder, wavName(scene, 'first'))), { code: 'ENOENT' });
  assert.deepEqual((await records.list(account)).entries, []);
});

test('并行完成与同题重试按场次和题号写入，保留回答、原转写和录音', async t => {
  const { root, account, records } = await fixture(t);
  const scene = { interview_session_id: 'scene', started_at: startedAt };
  assert.deepEqual(await Promise.all([records.begin(account, scene), records.begin(account, scene)]), [true, false]);
  const write = (id, patch, audio) => records.updateQuestion(account, 'scene', { id, ...patch }, audio);
  await Promise.all([
    write('one', { transcript: '原始转写' }, wav),
    write('two', { transcript: '第二题' }, wav),
    write('two', { answer: '已收到的片段', status: 'cancelled' }),
    write('one', { text: '编辑过的问题', answer: '已完成正文', status: 'done' }),
    write('one', { transcript: '原始转写' }, wav),
    write('three', { text: '第三题', answer: '出错前的片段', status: 'error' }),
  ]);
  const reopened = new InterviewRecords(root);
  const renamed = { ...account, username: 'renamed' };
  const { questions } = await reopened.get(renamed, 'scene');
  assert.deepEqual(questions.map(({ id, text, transcript, status, answer }) => ({ id, text, transcript, status, answer })), [
    { id: 'one', text: '编辑过的问题', transcript: '原始转写', status: 'done', answer: '已完成正文' },
    { id: 'two', text: '第二题', transcript: '第二题', status: 'cancelled', answer: '已收到的片段' },
    { id: 'three', text: '第三题', transcript: undefined, status: 'error', answer: '出错前的片段' },
  ]);
  assert.equal(questions[0].audioBytes, wav.length);
  assert(Number.isFinite(Date.parse(questions[0].audioRecordedAt)));
  assert.deepEqual(await reopened.audio(renamed, 'scene', 'one'), wav);
});

test('旧数据迁移失败保留原件，重试校验后按身份归档且不会重复导入', async t => {
  const { root, account, records } = await fixture(t);
  const legacy = path.join(root, hash([account.baseUrl, account.username]));
  await fs.mkdir(legacy, { recursive: true });
  const legacyJson = path.join(legacy, 'records.json');
  const legacyRecords = JSON.stringify([
    { id: 'archive', startedAt, elapsedSeconds: 12, chargedSeconds: 11,
      questions: [{ id: 'q1', text: '旧题', answer: '旧答', status: 'done', hasAudio: true },
        { id: 'lost', text: '缺录音的一题', hasAudio: true }] },
    { id: 'previous-user', startedAt: '2025-12-09T08:00:00Z',
      questions: [{ id: 'old', text: '同名旧用户的问答', hasAudio: true }] },
  ]);
  await fs.writeFile(legacyJson, legacyRecords);
  const legacyWav = path.join(legacy, wavName('archive', 'q1'));
  await fs.writeFile(legacyWav, wav);
  await fs.writeFile(path.join(legacy, wavName('previous-user', 'old')), wav);

  const fault = t.mock.method(fs, 'copyFile', async () => { throw Object.assign(new Error('模拟磁盘满'), { code: 'ENOSPC' }); });
  await assert.rejects(records.list(account), { code: 'ENOSPC' });
  fault.mock.restore();
  assert.equal(await fs.readFile(legacyJson, 'utf8'), legacyRecords);
  assert.deepEqual(await fs.readFile(legacyWav), wav);
  await assert.rejects(fs.access(records.folder(account)), { code: 'ENOENT' });

  const { entries, warning } = await records.list(account);
  assert.deepEqual(entries.map(entry => entry.id), ['archive']);
  assert.match(warning, /部分旧记录无法确认归属/);
  const { questions } = await records.get(account, 'archive');
  assert.equal(questions.length, 2);
  assert.equal(questions[0].answer, '旧答');
  assert.deepEqual(await records.audio(account, 'archive', 'q1'), wav);
  await assert.rejects(records.audio(account, 'archive', 'lost'), /录音文件已缺失/);
  await assert.rejects(records.get(account, 'previous-user'), /找不到该面试记录/);

  const reopened = new InterviewRecords(root);
  assert.deepEqual((await reopened.list(account)).entries, entries);
  const recreated = { ...account, userId: randomUUID(), createdAt: '2026-11-29T03:00:00Z' };
  assert.deepEqual((await reopened.list(recreated)).entries, []);
  assert.equal(await reopened.remove(account, 'archive'), true);
  assert.deepEqual((await new InterviewRecords(root).list(account)).entries, []);
  assert.equal(await fs.readFile(legacyJson, 'utf8'), legacyRecords);
  assert.deepEqual(await fs.readFile(legacyWav), wav);
});

test('音频落盘时磁盘空间不足保留文字，重试可补上录音', async t => {
  const { account, records } = await fixture(t);
  await records.begin(account, { interview_session_id: 'scene', started_at: startedAt });
  const fault = t.mock.method(fs, 'writeFile', async () => { throw Object.assign(new Error('模拟磁盘满'), { code: 'ENOSPC' }); });
  await assert.rejects(records.updateQuestion(account, 'scene', { id: 'q', transcript: '保留转写' }, wav), { code: 'ENOSPC' });
  fault.mock.restore();
  await records.updateQuestion(account, 'scene', { id: 'q', answer: '持续保存的回答', status: 'done' });
  assert.equal((await records.get(account, 'scene')).questions[0].text, '保留转写');
  await assert.rejects(records.audio(account, 'scene', 'q'), /录音文件已缺失/);
  await records.updateQuestion(account, 'scene', { id: 'q' }, wav);
  assert.deepEqual(await records.audio(account, 'scene', 'q'), wav);
  assert.equal((await records.get(account, 'scene')).questions[0].answer, '持续保存的回答');
});

test('进程写入半个 WAV 即退出，重启清理临时和无索引录音并保留已提交的文字', async t => {
  const { root, account, records } = await fixture(t);
  await records.begin(account, { interview_session_id: 'scene', started_at: startedAt });
  const child = [
    "const fs = require('node:fs/promises');",
    "const { InterviewRecords } = require(process.argv[1]);",
    "const writeFile = fs.writeFile;",
    "fs.writeFile = async (file, data, options) => {",
    "  await writeFile(file, data.subarray(0, 16), options);",
    "  process.exit(74);",
    "};",
    "const store = new InterviewRecords(process.argv[2]);",
    "store.updateQuestion(JSON.parse(process.argv[3]), 'scene', { id: 'q', transcript: '已提交' }, Buffer.alloc(128))",
    "  .catch(error => { console.error(error); process.exit(1); });",
  ].join('\n');
  await assert.rejects(promisify(execFile)(process.execPath, [
    '-e', child, require.resolve('../src/interview-records.cjs'), root, JSON.stringify(account),
  ]), { code: 74 });
  const folder = records.folder(account);
  assert((await fs.readdir(folder)).some(file => file.endsWith('.tmp')));
  await fs.writeFile(path.join(folder, wavName('deleted', 'orphan')), wav);
  const recovered = new InterviewRecords(root);
  assert.equal((await recovered.get(account, 'scene')).questions[0].text, '已提交');
  assert.deepEqual(await fs.readdir(folder), ['history.sqlite']);
  await assert.rejects(recovered.audio(account, 'scene', 'q'), /录音文件已缺失/);
});

test('SQLite 达到页数限制时回滚事务并保留已经保存的记录', async t => {
  const { directory } = await fixture(t);
  const db = new InterviewRecordDatabase(path.join(directory, 'limited.sqlite'), { initialize: true });
  try {
    db.begin('existing', startedAt);
    const { page_count } = db.db.prepare('PRAGMA page_count').get();
    db.db.exec('PRAGMA max_page_count = ' + page_count);
    assert.throws(() => db.transaction(() => {
      db.begin('new', startedAt);
      db.saveQuestion('new', { id: 'q', answer: '文字'.repeat(100000) });
    }), { errcode: 13 });
    assert.deepEqual(db.list().map(record => record.id), ['existing']);
    assert.equal(db.db.isTransaction, false);
  } finally { db.close(); }
});
