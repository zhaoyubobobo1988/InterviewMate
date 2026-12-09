// Isolated Business and real Indexer only. No Answer call. Random synthetic data.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {setTimeout:sleep} = require('node:timers/promises');
const {BusinessSession} = require('../src/business-session.cjs');
const {CampusLibrary} = require('../src/knowledge-batches.cjs');
const [baseUrl, output] = process.argv.slice(2);
assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
assert.ok(output);
async function main(){
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'kb-lifecycle-'));
  const report = {passed:false, environment:'Windows to dedicated Business and Indexer over loopback'};
  const accounts=[];
  const ids=()=>({username:'m'+randomBytes(3).toString('hex'),password:randomBytes(9).toString('base64url')});
  async function device(auth, register=true){
    const dir = await fs.mkdtemp(path.join(root,'device-'));
    const account = new BusinessSession(path.join(dir,'device'),()=>{});
    await account[register?'register':'login'](baseUrl,auth);
    accounts.push(account);
    return account;
  }
  function library(account) {
    return new CampusLibrary({provider:account.provider({baseUrl}),fetchService:fetch,saveVersion:async()=>{},
      editingAllowed:()=>!account.interview,progress:()=>{}});
  }
  async function settled(kb) {
    for(let i=0;i<180;i++){
      const v = await kb.list();
      if (v.documents.length && v.documents.every(doc=>['failed','ready'].includes(doc.stage))) return v;
      await sleep(400);
    }
    throw new Error('task did not settle');
  }
  const team=ids();
  const good=path.join(root,'合成说明.md'), bad=path.join(root,'空白资料.md'), other=path.join(root,'替代.md');
  const text='合成的春天测站项目采用甲组传感器。';
  await fs.writeFile(good,text);await fs.writeFile(bad,'   \n \n');await fs.writeFile(other,'合成任务仅用于验证新文档发布。');
  try {
    const original=await device(team), kb=library(original);
    const start = await kb.list();
    assert.deepEqual(await kb.addFiles([good,bad]),[]);
    const http=kb.fetchService;
    let captured, submits=0;
    kb.fetchService=async(url,options)=>{
      if(url.endsWith('/batches') && options.method==='POST'){
        submits++;
        captured=JSON.parse(options.body);
        const actual=await http(url,options);
        assert.equal(actual.status,202);
        await actual.arrayBuffer();
        throw new TypeError('synthetic response loss after server commit');
      }
      return http(url,options);
    };
    const receipt=await kb.submit();
    kb.fetchService=http;
    assert.equal(submits,1);
    assert.equal((await kb.request('/batches','POST',captured)).batch_id,receipt.batch_id);
    assert.equal((await kb.request('/drafts/'+captured.draft_id+'/discard','POST',{})).discarded,0);
    report.droppedResponseAndIdempotentReplay=true;
    const mixed=await settled(kb);
    const a=mixed.documents.find(d=>d.stage==='ready'), b=mixed.documents.find(d=>d.stage==='failed');
    assert.ok(a && b);
    assert.equal(mixed.ready,false);
    assert.equal(mixed.remaining_today,start.remaining_today-1);
    assert.equal((await kb.download(a.document_id)).toString(),text);
    await assert.rejects(kb.toggle(true),{status:409});
    report.partial={ready:1,failed:1,blocked:mixed.blocked_reason,error:b.error_code};
    for(let i=1;i<=mixed.limits.max_retries;i++){
      await kb.resolveFailure('retry',b.document_id,b.latest_revision_id);
      const after=await settled(kb), failed=after.documents.find(d=>d.document_id===b.document_id);
      assert.equal(failed.latest_revision_id,b.latest_revision_id);
      assert.equal(failed.retry_count,i);
      assert.equal(after.remaining_today,mixed.remaining_today);
    }
    await assert.rejects(kb.resolveFailure('retry',b.document_id,b.latest_revision_id),{status:409});
    report.retries={sameRevision:true,maximum:mixed.limits.max_retries,excessStatus:409,unchangedQuota:mixed.remaining_today};
    await kb.resolveFailure('cancel',b.document_id,b.latest_revision_id);
    assert.equal((await kb.list()).ready,true);
    assert.equal((await kb.list()).enabled,false);
    await kb.toggle(true);
    const previous=kb.enabledVersion;
    await fs.writeFile(good,'  \n');
    assert.deepEqual(await kb.addFiles([good]),[]);
    assert.equal((await kb.list()).enabled,true);
    assert.equal(kb.items[0].op,'replace');
    await kb.submit();
    const replacing=await settled(kb);
    assert.equal(replacing.ready,false);
    assert.equal(replacing.enabled,false);
    const r=replacing.documents[0];
    assert.equal(r.active_revision_id,a.active_revision_id);
    assert.notEqual(r.latest_revision_id,a.active_revision_id);
    assert.equal((await kb.download(a.document_id)).toString(),text);
    await kb.resolveFailure('cancel',a.document_id,r.latest_revision_id);
    const restored=await kb.list();
    assert.equal(restored.documents[0].latest_revision_id,a.active_revision_id);
    assert.ok(restored.ready && !restored.enabled && previous!==restored.knowledge_version);
    report.failedReplacement={oldBytesIntact:true,oldRevisionRestored:true,manualActivationRequired:true};
    await kb.removeDocument(a.document_id,a.filename);
    assert.deepEqual(await kb.addFiles([other]),[]);
    await kb.submit();
    const pending=await kb.list();
    assert.equal(pending.documents.length,1);
    assert.notEqual(pending.documents[0].document_id,a.document_id);
    await assert.rejects(kb.download(a.document_id),{status:404});
    report.mixedDelete={oldDownload:404,siblingStage:pending.documents[0].stage};
    const published=await settled(kb);
    assert.ok(published.ready && !published.enabled);
    assert.equal(published.remaining_today,0);
    const target=published.documents[0];
    const second=await device(ids());
    const foreign=library(second);
    assert.equal((await foreign.list()).documents.length,0);
    await assert.rejects(foreign.download(target.document_id),{status:404});
    assert.deepEqual(await kb.addFiles([other]),[]);
    const oldDraft=kb.draftId;
    const newDevice=library(await device(team,false));
    const fromCloud=await newDevice.list();
    assert.equal(fromCloud.enabled,false);
    assert.equal(fromCloud.documents[0].document_id,target.document_id);
    assert.equal(fromCloud.draft.items.length,0);
    await assert.rejects(kb.list(), {status:401});
    assert.equal((await newDevice.request('/drafts/'+oldDraft+'/discard','POST',{})).discarded,0);
    await assert.rejects(newDevice.request('/staged-files/'+kb.items[0].stage_id+'?draft_id='+oldDraft,'DELETE'),{status:404});
    assert.equal((await foreign.request('/drafts/'+oldDraft+'/discard','POST',{})).discarded,0);
    report.isolation={foreignDownload:404,oldLogin:401,newDeviceDocuments:fromCloud.documents.length,
      newDeviceDisabled:true,newDeviceDraftItems:0,otherLoginDiscarded:0};
    accounts.shift(); // explicitly revoked by signing into the same synthetic account on another device
    await newDevice.close(); await foreign.close();
    report.passed=true;
  } finally {
    for(const account of accounts) if(account.signedIn) await account.logout().catch(e=>{report.logoutError=e.code;});
    await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
    await fs.rm(root,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
