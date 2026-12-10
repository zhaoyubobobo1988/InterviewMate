const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { CampusLibrary } = require('../src/knowledge-batches.cjs');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'campus-kb-'));
  const files = [path.join(root, 'A.md'), path.join(root, '新增.md')];
  const content = Buffer.alloc(235701, 'A');
  await Promise.all(files.map(file => fs.writeFile(file, content)));
  const state = { version: 'a', live: true, active: false, stages: [], requests: [], saved: [], progress: [],
    old: randomUUID(), other: randomUUID(), receipts: new Map(), lookups: 0, posts: 0 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.slice('/v1/knowledge'.length);
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = Buffer.concat(parts);
    state.requests.push([req.method, route]);
    const json = value => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.headers.authorization !== 'Bearer fixture') return res.writeHead(401).end();
    if (route === '/documents') {
      const documents = [{ document_id: state.old, filename: 'a.md' }];
      if (state.oldInterface) return json({ ready: state.live, documents });
      return json({ ready: state.live, knowledge_version: state.version, documents,
        limits: { formats: ['md'], max_file_bytes: 300000 } });
    }
    if (route === '/activate') {
      if (!state.live) { res.statusCode = 409; return json({code: 'knowledge_not_ready'}); }
      return json({ knowledge_version: state.version });
    }
    if (route === '/staged-files') {
      const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
      const file = form.get('file');
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), content);
      assert.deepEqual(Array.from(form.keys()), ['draft_id', 'file']);
      const stage = { stage_id: randomUUID(), filename: file.name, draft_id: form.get('draft_id') };
      state.stages.push(stage);
      if (state.loseUpload) { state.loseUpload = false; return res.destroy(); }
      return json(stage);
    }
    if (route === '/batches') {
      state.posts++;
      const payload = JSON.parse(body);
      state.posted = payload;
      if (state.reject) { res.statusCode = 429; return json({ code: 'daily_batch_limit_reached' }); }
      const receipt = { batch_id: randomUUID() };
      state.version = 'b';
      state.receipts.set(payload.idempotency_key, receipt);
      if (state.lost) return res.destroy();
      return json(receipt);
    }
    if (route.startsWith('/batches/by-key/')) {
      state.lookups++;
      if (state.offline) return res.destroy();
      const result = state.receipts.get(route.split('/').pop());
      if (!result) { res.statusCode = 404; return json({}); }
      return json(result);
    }
    if (route.startsWith('/drafts/') || route.startsWith('/staged-files/')) {
      state.cleanup = route + url.search;
      return res.writeHead(204).end();
    }
    if (route.endsWith('/retry') || route.endsWith('/cancel')) return json(JSON.parse(body));
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.close(); server.closeAllConnections(); await fs.rm(root, {recursive:true,force:true}); });
  const make = savedVersion => new CampusLibrary({
    provider: { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey:'fixture' },
    fetchService: fetch, savedVersion, saveVersion: async v => state.saved.push(v),
    editingAllowed: () => !state.active, progress: event => state.progress.push(event),
  });
  return { state, files, make, kb: make() };
}

test('旧接口缺少文件限制时提示升级，服务更新后可正常上传', async t => {
  const { state, files, kb } = await setup(t);
  state.oldInterface = true;
  await assert.rejects(kb.list(), /知识库服务未返回文件限制/);
  await assert.rejects(kb.addFiles(files), /知识库服务未返回文件限制/);
  assert.deepEqual(state.requests, [['GET', '/documents'], ['GET', '/documents']]);
  state.oldInterface = false;
  assert.equal((await kb.list()).ready, true);
  assert.deepEqual(await kb.addFiles(files), []);
  assert.equal(state.stages.length, 2);
});

test('多文件真实 HTTP 上传、逐份进度、同名替换、混合删除与双击幂等', async t => {
  const { state, files, kb } = await setup(t);
  await kb.toggle(true);
  assert.deepEqual(await kb.addFiles(files), []);
  await kb.removeDocument(state.other, 'old.md');
  assert.equal((await kb.list()).enabled, true);
  assert.deepEqual((await kb.list()).draft.items.map(x => x.op), ['replace','add','delete']);
  for (const [i, filename] of files.entries()) {
    const steps = state.progress.filter(e => e.filename === path.basename(filename)).map(e => e.percent);
    assert.ok(steps.includes(0) && steps.at(-1) === 100 && steps.some(n => n > 0 && n < 100));
    assert.equal(state.stages[i].draft_id, kb.draftId);
  }
  assert.equal(typeof kb.download, 'undefined');
  const [a,b] = await Promise.all([kb.submit(),kb.submit()]);
  assert.deepEqual(a,b);
  assert.equal(state.posts,1);
  assert.equal(state.posted.operations[0].document_id,state.old);
  assert.equal(state.posted.draft_id,state.stages[0].draft_id);
  assert.equal(state.posted.operations.some(i => 'filename' in i || 'kind' in i),false);
  assert.equal((await kb.list()).enabled,false);
  assert.equal(kb.items.length,0);
  await kb.close();
  assert.equal(state.cleanup,undefined);
});

test('服务端收件后掉线，通过原幂等键确认，不再创建批次', async t => {
  const {state, kb, files} = await setup(t);
  await kb.addFiles(files);
  state.lost = state.offline = true;
  await assert.rejects(kb.submit(), /结果待确认/);
  await assert.rejects(kb.withdraw(kb.items[0].stage_id), /确认/);
  state.active = true;
  state.offline = false;
  assert.deepEqual(await kb.submit(),state.receipts.get(state.posted.idempotency_key));
  assert.equal(state.posts,1);
  assert.equal(state.lookups,2);
});

test('新设备、旧偏好和失败时均不能自动开启，手动开启与换题相互独立', async t => {
  const { state, kb, make } = await setup(t);
  assert.equal((await kb.list()).enabled,false);
  const old = make('a');
  assert.equal((await old.list()).enabled,true);
  state.version='b';
  assert.equal((await old.list()).enabled,false);
  assert.deepEqual(state.saved,[null]);
  state.live = false;
  await assert.rejects(kb.toggle(true), /尚未就绪/);
  state.live = true;
  assert.equal((await kb.list()).enabled,false);
  state.active = true;
  assert.equal(await kb.toggle(true),true);
  assert.equal((await make().list()).enabled,false);
  assert.equal(await kb.toggle(false),false);
});

test('独立草稿、面试冻结与退出清理只使用当前 draft_id', async t => {
  const {state, kb, files, make} = await setup(t);
  await kb.addFiles(files);
  const second = make();
  assert.notEqual(second.draftId,kb.draftId);
  assert.equal((await second.list()).draft.items.length,0);
  state.active=true;
  await assert.rejects(kb.submit(),/不能提交/);
  await assert.rejects(kb.withdraw(kb.items[0].stage_id),/冻结/);
  await assert.rejects(kb.removeDocument(state.other,'other.md'),/冻结/);
  await assert.rejects(kb.resolveFailure('retry',state.old,0),/冻结/);
  await assert.rejects(kb.resolveFailure('cancel',state.old,0),/冻结/);
  assert.equal((await kb.list()).draft.items.length,2);
  state.active=false;
  await kb.withdraw(kb.items[0].stage_id);
  assert.equal(state.cleanup,'/staged-files/'+state.stages[0].stage_id+'?draft_id='+kb.draftId);
  state.active=true;
  await kb.close();
  assert.equal(state.cleanup,'/drafts/'+kb.draftId+'/discard');
  await assert.rejects(kb.list(),/切换/);
});

test('拒绝提交后可编辑，整批重试重置启用偏好，放弃不重置', async t => {
  const {state,kb} = await setup(t);
  await kb.removeDocument(state.other,'a.md');
  state.reject=true;
  await assert.rejects(kb.submit(),/次数/);
  await kb.withdraw(state.other);
  for (const action of ['retry','cancel']) {
    await kb.toggle(true);
    assert.deepEqual(await kb.resolveFailure(action,state.old,0),{retry_count:0});
    assert.deepEqual(state.requests.at(-1),['POST','/batches/'+state.old+'/'+action]);
    assert.equal((await kb.list()).enabled,action==='cancel');
  }
  assert.equal(state.posts,1);
  await assert.rejects(kb.resolveFailure('retry','../private',state.other), /无效/);
});

test('校园打包源码没有本地解析、旧协议、草稿文件或本机检索入口',async () => {
  const source = path.join(__dirname,'../src');
  const paths = (await fs.readdir(source,{recursive:true})).filter(name => /\.(cjs|js|html)$/.test(name));
  const all = (await Promise.all(paths.map(name => fs.readFile(path.join(source,name),'utf8')))).join('\n');
  assert.doesNotMatch(all,/knowledge\.json|knowledge-drafts\.json|contextId|\/answer-context|knowledge:search|kb-note|kb-strict|kb-top-k|mammoth|pdf-parse|资料类别|server-knowledge:(download|preview)|downloadOriginal|previewOriginal|下载原件|预览原件/);
  assert.equal(paths.includes('knowledge.cjs'),false);
});

test('部分上传丢回执后仍会清理原草稿，不能把未知原件遗弃到新批次', async t => {
  const { state, files, kb } = await setup(t);
  state.loseUpload = true;
  const id = kb.draftId;
  assert.equal((await kb.addFiles(files)).length, 1);
  assert.equal(kb.items.length, 1);
  await kb.submit();
  assert.notEqual(kb.draftId, id);
  await kb.close();
  assert.equal(state.cleanup, '/drafts/' + id + '/discard');
});
