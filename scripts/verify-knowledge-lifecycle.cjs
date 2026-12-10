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
      if (!v.current_batch || v.current_batch.status === 'failed') return v;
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
    const fixed=path.join(root,'不变.md'), removed=path.join(root,'删除.md');
    await fs.writeFile(fixed,'稳定文档，仅验证原件和索引复用。');
    await fs.writeFile(removed,'测试成功切换前保留，切换后删除。');
    assert.deepEqual(await kb.addFiles([good,fixed,removed]),[]);
    assert.equal((await kb.list()).documents.length,0);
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
    const before=await settled(kb);
    assert.ok(before.ready && !before.enabled && before.documents.length===3);
    assert.equal(before.remaining_today,start.remaining_today-1);
    await kb.toggle(true);
    const previous=kb.enabledVersion;
    const doc=(view,file)=>view.documents.find(d=>d.filename===path.basename(file));
    const b=doc(before,removed);
    const refs=view=>view.documents.map(d=>d.active_revision_id).sort();
    const prepare=async extra=>{
      await fs.writeFile(good,'更新后的合成项目使用乙组传感器。');
      assert.deepEqual(await kb.addFiles([good,extra]),[]);
      await kb.removeDocument(b.document_id,b.filename);
      assert.deepEqual(kb.items.map(i=>i.op),['replace','add','delete']);
      assert.equal((await kb.list()).enabled,true);
      const receipt=await kb.submit();
      assert.equal(kb.enabledVersion,null);
      const building=await kb.list();
      if(building.current_batch && building.current_batch.status!=='failed'){
        assert.equal(building.ready,false);
        assert.deepEqual(refs(building),refs(before));
        report.observedBuild=true;
      }
      return receipt;
    };
    const failed=await prepare(bad);
    const rollback=await settled(kb);
    assert.equal(rollback.current_batch.status,'failed');
    assert.deepEqual(refs(rollback),refs(before));
    assert.ok(rollback.ready && !rollback.enabled && previous!==rollback.knowledge_version);
    assert.equal(rollback.remaining_today,before.remaining_today-1);
    assert.doesNotMatch(JSON.stringify(rollback),/object_key|download_url|preview_url/);
    const second=await device(ids());
    const foreign=library(second);
    assert.equal((await foreign.list()).documents.length,0);
    await assert.rejects(foreign.resolveFailure('retry',failed.batch_id,0),{status:404});
    report.rollback={preserved:3,manualActivation:true,operations:rollback.current_batch.operations.map(x=>[x.op,x.stage,x.error_code])};
    for(let i=1;i<=rollback.limits.max_retries;i++){
      await kb.toggle(true);
      await kb.resolveFailure('retry',failed.batch_id,i-1);
      const retry=await settled(kb);
      assert.ok(retry.ready && !retry.enabled);
      assert.equal(retry.current_batch.batch_id,failed.batch_id);
      assert.equal(retry.current_batch.retry_count,i);
      assert.equal(retry.remaining_today,rollback.remaining_today);
      assert.deepEqual(refs(retry),refs(before));
    }
    await assert.rejects(kb.resolveFailure('retry',failed.batch_id,rollback.limits.max_retries),{status:409});
    report.retries={sameBatch:true,maximum:rollback.limits.max_retries,excessStatus:409,unchangedQuota:rollback.remaining_today};
    await kb.toggle(true);
    await prepare(other);
    const published=await settled(kb);
    assert.ok(published.ready && !published.enabled && !published.current_batch);
    assert.equal(published.remaining_today,0);
    assert.equal(published.documents.length,3);
    assert.ok(!doc(published,removed) && doc(published,other));
    assert.equal(doc(published,fixed).active_revision_id,doc(before,fixed).active_revision_id);
    assert.equal(doc(published,good).document_id,doc(before,good).document_id);
    assert.notEqual(doc(published,good).active_revision_id,doc(before,good).active_revision_id);
    await assert.rejects(kb.request('/batches/'+failed.batch_id),{status:404});
    report.mixedChange={retained:1,added:1,replaced:1,removed:1,noOldFailure:true};
    const target=published.documents[0];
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
    report.isolation={foreignRetry:404,oldLogin:401,newDeviceDocuments:fromCloud.documents.length,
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
