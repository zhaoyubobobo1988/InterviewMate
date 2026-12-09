// Isolated loopback only. No production profile, customer files or saved login.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { BusinessSession } = require('../src/business-session.cjs');
const { CampusLibrary } = require('../src/knowledge-batches.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');

const [businessUrl, answerUrl, output] = process.argv.slice(2);
if (!output || ![businessUrl, answerUrl].every(url => /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(url))) {
  throw new Error('Usage: node scripts/verify-personal-rag.cjs http://127.0.0.1:PORT/v1 http://127.0.0.1:PORT/v1 OUTPUT.json [--answer]');
}

async function verify() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'campus-'));
  const account = new BusinessSession(path.join(scratch, 'device'), () => {});
  const report = { passed: false, platform: process.platform, node: process.versions.node, progress: [], states: [] };
  const username = process.env.KB_TEST_USER || 'k' + randomBytes(3).toString('hex');
  let kb;
  const contents = ['海星项目部署了青石检索服务，项目的联调代号是海星七号。', '文档索引每周五生成维护清单。'];
  const files = ['海星项目.md','维护清单.md'].map(n => path.join(scratch,n));
  async function published() {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const view = await kb.list();
      const status = view.documents.map(d => d.stage);
      if (JSON.stringify(status) !== JSON.stringify(report.states.at(-1))) { report.states.push(status); console.log('Published states',status); }
      if (view.documents.some(d => d.stage === 'failed')) throw new Error('建库失败 ' + view.documents.map(d => d.error_code).join(','));
      if (view.ready && view.documents.length === files.length) return view;
      await sleep(500);
    }
    throw new Error('建库等待超时');
  }
  try {
    await account.register(businessUrl, { username, password: randomBytes(10).toString('base64url') });
    console.log('Isolated synthetic account', username);
    report.registered = true;
    const provider = account.provider({baseUrl:businessUrl});
    const options = { provider, fetchService:fetch, editingAllowed:() => !account.interview,
      saveVersion:async () => {}, progress: ({percent}) => report.progress.push(percent) };
    kb = new CampusLibrary(options);
    const before = await kb.list();
    assert.equal(before.ready,false);
    assert.equal(before.documents.length,0);
    for (const [i,file] of files.entries()) await fs.writeFile(file,contents[i]);
    assert.deepEqual(await kb.addFiles(files),[]);
    const pending = await kb.list();
    assert.equal(pending.draft.items.length,2);
    assert.equal(pending.documents.length,0);
    report.draftDoesNotPublish = true;
    const receipts = await Promise.all([kb.submit(),kb.submit()]);
    assert.equal(receipts[0].batch_id,receipts[1].batch_id);
    report.sameReceipt = true;
    const ready = await published();
    assert.equal(ready.enabled,false);
    assert.equal(ready.remaining_today,before.remaining_today-1);
    for (const doc of ready.documents) {
      const src = files.findIndex(file => path.basename(file) === doc.filename);
      assert.equal((await kb.download(doc.document_id)).toString(),contents[src]);
    }
    report.downloads = 2;
    await kb.toggle(true);
    const oldVersion = kb.enabledVersion;
    const other = new CampusLibrary(options);
    const same = await other.list();
    assert.equal(same.documents.length,2);
    assert.equal(same.enabled,false);
    report.newDevicePreferenceOff = true;
    await other.close();
    if (process.argv.includes('--answer')) {
      const end = Date.now() + 240000;
      while ((await account.refreshBalance()).balance.gift_seconds <= 0) {
        if (Date.now() > end) throw new Error('隔离账号未发测试额度');
        await sleep(2000);
      }
      const inFlightDraft = new CampusLibrary(options);
      assert.deepEqual(await inFlightDraft.addFiles([files[0]]), []);
      const pendingId = inFlightDraft.draftId;
      const {stage_id} = inFlightDraft.items[0];
      const operations = [{op:'replace', document_id:inFlightDraft.items[0].document_id,stage_id}];
      await account.start();
      console.log('Isolated interview started');
      assert.equal((await kb.list()).interview_active,true);
      assert.equal(await kb.toggle(false),false);
      assert.equal(await kb.toggle(true),true);
      report.interviewSwitch = true;
      report.blocked = {};
      const doc = ready.documents[0];
      for (const [what, route, method, data] of [
        ['submit','/batches','POST',{draft_id:pendingId,idempotency_key:randomUUID(),operations}],
        ['withdraw','/staged-files/'+stage_id+'?draft_id='+pendingId,'DELETE'],
        ...['retry','cancel'].map(name=>[name,'/documents/'+doc.document_id+'/'+name,'POST',{revision_id:doc.latest_revision_id}]),
      ]) {
        await assert.rejects(kb.request(route,method,data), e => {report.blocked[what]=e.status;return e.status===409 && /面试/.test(e.message);});
      }
      await inFlightDraft.close();
      report.exitDiscardDuringInterview = true;
      const client = new ServerAnswers();
      const events = [];
      await client.answer({...account.provider({baseUrl:businessUrl},true),baseUrl:answerUrl},
        {systemPrompt:'请简洁回答',styleName:'简短直答'},'海星项目的联调代号是什么？',e=>events.push(e),
        AbortSignal.timeout(60000),{question_id:randomUUID()},kb.enabledVersion);
      const evidence = events.find(e => e.type === 'knowledge');
      assert.equal(evidence.reason,'grounded');
      assert.ok(evidence.sources.some(s => s.text.includes('海星七号')));
      assert.equal(events.at(-1).type,'done');
      assert.ok(events.some(e => e.type === 'delta' && e.delta.trim()));
      report.sse = { events: events.map(e=>e.type), sources:evidence.sources.length,
        answerContainsMarker:events.map(e=>e.delta || '').join('').includes('海星七号') };
      report.sse.generatedBy = process.env.KB_GENERATOR || 'unspecified';
      report.sse.retrievalTimings = evidence.timingsMs;
      await kb.toggle(false);
      const settlement = await account.end();
      report.interviewEnded = !account.interview;
      if (settlement?.settlement) report.endReason = settlement.settlement.end_reason;
      await assert.rejects(kb.request('/staged-files/'+stage_id+'?draft_id='+pendingId,'DELETE'),{status:404});
      report.exitDiscardVerified = true;
    }
    await fs.writeFile(files[0], '海星项目新版代号为海星八号。');
    assert.deepEqual(await kb.addFiles([files[0]]),[]);
    assert.equal(kb.items[0].op,'replace');
    await kb.submit();
    const changed = await published();
    const stale = new CampusLibrary({...options,savedVersion:oldVersion});
    assert.equal((await stale.list()).enabled,false);
    assert.notEqual(changed.knowledge_version,oldVersion);
    assert.equal(changed.enabled,false);
    const revised = changed.documents.find(d=>d.filename === path.basename(files[0]));
    assert.equal((await kb.download(revised.document_id)).toString(),'海星项目新版代号为海星八号。');
    report.replacementVerified = true;
    for (const doc of changed.documents) await kb.removeDocument(doc.document_id,doc.filename);
    await kb.submit();
    const empty = await kb.list();
    assert.equal(empty.documents.length,0);
    assert.equal(empty.ready,false);
    report.remaining = empty.remaining_today;
    report.removedAll = true;
    if (process.env.KB_GENERATOR === 'test-deepseek') assert.ok(report.sse.answerContainsMarker, '正文没有包含测试代号');
    report.passed = true;
  } finally {
    try {
      if (account.interview) await account.end();
      if (kb) await kb.close();
      if (account.signedIn) await account.logout();
    } finally {
      await fs.rm(scratch,{recursive:true,force:true});
      await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
    }
  }
}
verify().catch(error=>{ console.error(error.stack); process.exitCode=1; });
