// Disposable isolated accounts only. No LLM, no client profile. Credit comes from test admin.
const assert = require('node:assert/strict');
const { randomBytes,randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');
const {BusinessSession} = require('../src/business-session.cjs');
const {CampusLibrary} = require('../src/knowledge-batches.cjs');
const {headers} = require('../src/core.cjs');
const [baseUrl, output,username] = process.argv.slice(2);
assert.match(baseUrl,/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
assert.match(username,/^kbwin\d{1,3}$/);
const newFile=async (dir,n)=>{const p=path.join(dir,n+'.md');await fs.writeFile(p,'联调测试的临时文件，记录单个批次的处理结果。');return p;};
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kb-race-'));
  const report={passed:false};
  const account=new BusinessSession(path.join(root,'device'),()=>{});
  try {
    await account.register(baseUrl,{username,password:randomBytes(9).toString('base64url')});
    console.log('synthetic test user registered',username);
    const provider=account.provider({baseUrl});
    const make=()=>new CampusLibrary({provider,fetchService:fetch,saveVersion:async()=>{},
      editingAllowed:()=>!account.interview,progress:()=>{}});
    const kb=make(), frozen=make();
    const files=await Promise.all(['一','二','三'].map(n=>newFile(root,n)));
    assert.deepEqual(await kb.addFiles(files.slice(0,2)),[]);
    assert.deepEqual(await frozen.addFiles(files.slice(-1)),[]);
    const due=Date.now()+300000;
    while((await account.refreshBalance()).balance.gift_seconds<=0){
      if(Date.now()>due)throw new Error('test credit timeout');
      await sleep(2500);
    }
    const payload={draft_id:kb.draftId,idempotency_key:randomUUID(),operations:kb.items.map(({op,stage_id})=>({op,stage_id}))};
    const [start,receipt]=await Promise.allSettled([account.start(),kb.request('/batches','POST',payload)]);
    assert.equal(start.status,'fulfilled');
    report.raceOutcome=receipt.status==='fulfilled'?'committed-before-start':'blocked-after-start';
    if(receipt.status==='rejected'){
      assert.equal(receipt.reason.status,409);
      const before=await kb.list();
      assert.equal(before.documents.length,0);
      assert.equal(before.remaining_today,before.limits.daily_batches);
      await account.end();
      await kb.request('/batches','POST',payload);
      await account.start();
    }
    const during=await kb.list();
    report.firstStages=during.documents.map(d=>d.stage);
    assert.ok(during.interview_active && !during.ready);
    await assert.rejects(kb.toggle(true),{status:409});
    const form=new FormData();
    form.set('draft_id',randomUUID());form.set('file',new Blob(['text']),'test.md');
    const reject=await fetch(baseUrl+'/knowledge/staged-files',{method:'POST',body:form,headers:headers(provider)});
    report.unauthorizedStage=reject.status;
    assert.equal(reject.status,409);
    assert.equal((await reject.json()).detail.code,'interview_in_progress');
    assert.equal((await frozen.list()).draft.items.length,1);
    await assert.rejects(frozen.withdraw(frozen.items[0].stage_id),/冻结/);
    for(let i=0;i<120 && !(await kb.list()).ready;i++)await sleep(500);
    const complete=await kb.list();
    assert.ok(complete.interview_active && complete.ready && !complete.enabled);
    assert.equal(complete.documents.length,2);
    report.completedWhileActive=complete.documents.length;
    assert.equal(complete.remaining_today,complete.limits.daily_batches-1);
    await kb.toggle(true);await kb.toggle(false);
    await account.end();
    await frozen.withdraw(frozen.items[0].stage_id);
    assert.equal(frozen.items.length,0);
    report.frozenThenRestored=true;
    await kb.close();await frozen.close();
    const after=make();
    for(const doc of (await after.list()).documents)assert.ok((await after.download(doc.document_id)).length>0);
    report.committedSurvivedDiscard=true;
    await after.close();
    report.passed=true;
  } finally {
    if(account.interview)await account.end();
    if(account.signedIn)await account.logout();
    await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
    await fs.rm(root,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
