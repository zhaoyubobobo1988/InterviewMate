const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');
const { InterviewRecords } = require('../src/interview-records.cjs');

test('本地历史按账号统计空间，缺少单题录音时仍导出整场 ZIP', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'interviewmate-history-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const records = new InterviewRecords(path.join(directory, 'records'));
  const account = { baseUrl: 'https://school.example/v1', username: 'student' };
  const other = { ...account, username: 'other' };
  const scene = 'scene';
  const wav = Buffer.from('original wav bytes');
  await records.begin(account, { interview_session_id: scene, started_at: '2026-11-29T02:10:00Z' });
  await records.updateQuestion(account, scene, { id: 'first', text: '第一题', answer: '第一题回答' }, wav);
  await records.updateQuestion(account, scene, { id: 'second', text: '第二题', answer: '保留第二题回答' }, wav);
  await records.finish(account, { interview_session_id: scene, ended_at: '2026-11-29T02:10:12Z', elapsed_seconds: 12, charged_seconds: 12 });
  await fs.unlink(records.audioFile(records.folder(account), scene, 'second'));

  const index = await fs.stat(path.join(records.folder(account), 'records.json'));
  assert.equal(await records.storageBytes(account), index.size + wav.length);
  assert.equal(await records.storageBytes(other), 0);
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
});
