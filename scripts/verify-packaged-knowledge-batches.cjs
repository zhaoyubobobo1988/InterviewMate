// Run with Electron. Isolated profile, hidden Chromium window, fixture IPC, no network.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const archive = path.resolve(process.argv[2]);
const resultPath = path.resolve(process.argv[3]);
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'im-kb-ui-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const checks = {};
function fixtures() {
  const doc = {document_id:'doc',stage:'ready', active_revision_id:'active',latest_revision_id:'active',
    filename:'已发布的资料.md',size_bytes:132};
  window.view = { documents:[doc], enabled:false,ready:true,used_bytes:132,remaining_today:2,
    limits:{formats:['pdf','md'],max_file_bytes:7340032,max_total_bytes:128*1024*1024,
      max_documents:11,max_retries:2,max_operations:17,daily_batches:4,max_staged_files:8,max_staged_bytes:999},
    draft:{items:[{op:'delete',document_id:'doc',filename:doc.filename}]} };
  window.workbench = {
    listServerKnowledge: async () => structuredClone(view),
    onKnowledgeProgress: fn => {window.reportProgress=fn;},
    toggleServerKnowledge: async on => {view.enabled=on;return on;},
    submitKnowledgeBatch: async () => {view.enabled=false;view.draft.items=[];},
  };
}
async function renderer() {
  const $ = id => document.getElementById(id);
  const passed = [];
  const expect = (name, value) => { if(!value) throw new Error(name);passed.push(name); };
  const ui=window.KnowledgeUI;
  $('workbench-main').hidden=false;
  $('knowledge').hidden=false;
  ui.setSession(true,false,false);
  ui.init();
  await ui.refreshServerDocuments();
  const home=$('kb-home-enabled'), kb=$('kb-server-enabled');
  const list=$('kb-server-documents');
  const byText = t => [...list.querySelectorAll('button')].find(b=>b.textContent===t);
  expect('single-page',document.querySelectorAll('[data-view="knowledge"]').length===1 && !document.querySelector('#kb-search,#kb-note'));
  expect('server-limits',$('kb-formats').textContent.includes('7 MiB') && $('kb-capacity').textContent.includes('11') &&
    $('kb-batch-quota').textContent.includes('2 / 4'));
  expect('management-only', byText('替换') && byText('删除') && !/下载|预览/.test(list.textContent));
  expect('draft-visible',$('kb-batch-draft').textContent.includes('待删除'));
  home.click();
  await new Promise(resolve => setTimeout(resolve,0));
  expect('shared-enable',home.checked && kb.checked && view.enabled);
  ui.setSession(true,true,false);
  expect('freeze',$('kb-server-upload').disabled && $('kb-batch-submit').disabled &&
    $('kb-batch-draft').querySelector('button').disabled && byText('替换').disabled && byText('删除').disabled && !kb.disabled);
  kb.click();
  await new Promise(resolve => setTimeout(resolve,0));
  expect('disable-in-interview',!home.checked && !kb.checked);
  ui.setSession(true,false,false);
  expect('unfreeze',!$('kb-batch-submit').disabled);
  reportProgress({filename:'上传.md',percent:41});
  expect('upload-41',$('kb-progress').value===41 && $('kb-progress-label').textContent.includes('41%'));
  await $('kb-batch-submit').onclick();
  expect('commit-reset',!kb.checked && !$('kb-batch-draft').children.length);
  view.ready=false;
  const pending=$('kb-update-list'), actions=$('kb-update-actions');
  const control=t=>[...actions.querySelectorAll('button')].find(b=>b.textContent===t);
  const item={op:'replace',filename:'新的资料.md'};
  view.current_batch={status:'processing',operations:[item,{op:'delete',filename:'删除.md',stage:'pending_delete'}]};
  for(const [stage,label] of Object.entries({queued:'排队中',parsing:'解析文档',chunking:'切分文本',embedding:'向量化',publishing:'发布索引',prepared:'等待整批发布'})){
    item.stage=stage;
    await ui.refreshServerDocuments();
    expect(stage,pending.textContent.includes(label) && !pending.textContent.includes('%') && kb.disabled &&
      list.textContent.includes('已发布的资料') && !list.textContent.includes(item.filename) && byText('删除').disabled);
  }
  view.ready=true;
  Object.assign(item,{stage:'failed',error_code:'empty_document'});
  Object.assign(view.current_batch,{status:'failed',retry_count:2});
  await ui.refreshServerDocuments();
  expect('failure-limit',pending.textContent.includes('未提取到有效内容') && pending.textContent.includes('未删除') &&
    control('整批重试').disabled && !control('放弃本次更新').disabled && !kb.disabled && !kb.checked);
  ui.setSession(true,true,false);
  expect('failure-frozen',control('放弃本次更新').disabled && !kb.disabled);
  ui.clearServerDocuments();
  expect('account-reset',!list.textContent && !pending.textContent && !$('kb-batch-quota').textContent && !home.checked && home.disabled);
  return passed;
}
app.whenReady().then(async () => {
  const src=path.join(archive,'src');
  for (const name of ['main.cjs','preload.cjs','knowledge-batches.cjs','server-answers.cjs','ui/index.html','ui/knowledge.js','ui/renderer.js','ui/styles.css','ui/artwork.css']) {
    const payload=fs.readFileSync(path.join(src,name));
    checks[name]=hash(payload);
    assert.equal(checks[name],hash(fs.readFileSync(path.join(__dirname,'../src',name))));
  }
  assert.ok(!fs.existsSync(path.join(src,'knowledge.cjs')));
  for(const name of ['pdf-parse','mammoth']) assert.ok(!fs.existsSync(path.join(archive,'node_modules',name)));
  const root=path.join(profile,'fixture');
  fs.mkdirSync(root);
  for(const name of ['index.html','styles.css','artwork.css','knowledge.js'])
    fs.writeFileSync(path.join(root,name),fs.readFileSync(path.join(src,'ui',name)));
  fs.writeFileSync(path.join(root,'audio.js'),'('+fixtures.toString()+')();');
  fs.writeFileSync(path.join(root,'renderer.js'),'window.verifyComponent='+renderer.toString()+';');
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,cb)=>cb({cancel:true}));
  const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false}});
  try {
    await win.loadFile(path.join(root,'index.html'));
    const passed=await win.webContents.executeJavaScript('window.verifyComponent()');
    fs.writeFileSync(resultPath,JSON.stringify({runtime:process.versions.electron,fixture:'hidden Chromium with fixture IPC; extracted app.asar sources',checks,passed},null,2));
    console.log(passed.length+' packed UI assertions passed');
  } finally { win.destroy(); }
}).then(()=>app.exit(0),err=>{ console.error(err.stack); app.exit(1); });
