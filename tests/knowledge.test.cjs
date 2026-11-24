const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { KnowledgeStore, extractDocument, chunksOf, MAX_FILE_BYTES } = require('../src/knowledge.cjs');
const { ServerAnswers } = require('../src/server-answers.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-knowledge-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, store: await KnowledgeStore.open(path.join(root, 'knowledge.json')) };
}

test('真实 PDF、DOCX、Markdown、TXT 都能提取正文，空白扫描式 PDF 显式提示 OCR', async t => {
  const { root } = await workspace(t);
  const fixture = name => path.join(__dirname, 'fixtures/knowledge', name);
  assert.match((await extractDocument(fixture('sample.pdf'))).text, /Atlas project retention is 47 days/);
  assert.match((await extractDocument(fixture('sample.docx'))).text, /纸鹤.*47分钟/);
  for (const extension of ['md', 'txt']) {
    const file = path.join(root, `笔记.${extension}`);
    await fs.writeFile(file, 'MySQL 的事务与 Redis 缓存。');
    assert.equal((await extractDocument(file)).text, 'MySQL 的事务与 Redis 缓存。');
  }
  const blank = Buffer.from(await fs.readFile(fixture('sample.pdf')));
  const original = 'Atlas project retention is 47 days. Knowledge import test.';
  const offset = blank.indexOf(original); assert(offset > 0);
  blank.fill(32, offset, offset + original.length);
  await fs.writeFile(path.join(root, 'blank.pdf'), blank);
  await assert.rejects(extractDocument(path.join(root, 'blank.pdf')), /OCR/);
});

test('导入拒绝超限、非 UTF-8 文本和旧 DOC，错误不会伪装为成功', async t => {
  const { root } = await workspace(t);
  const file = path.join(root, 'large.pdf');
  await fs.writeFile(file, ''); const handle = await fs.open(file, 'r+'); await handle.truncate(MAX_FILE_BYTES + 1); await handle.close();
  await assert.rejects(extractDocument(file), /20 MB/);
  await fs.writeFile(path.join(root, 'old.doc'), 'not docx');
  await assert.rejects(extractDocument(path.join(root, 'old.doc')), /DOCX/);
  await fs.writeFile(path.join(root, 'gbk.txt'), Buffer.from([0x81, 0xff]));
  await assert.rejects(extractDocument(path.join(root, 'gbk.txt')), /UTF-8/);
  await fs.writeFile(path.join(root, 'invalid.pdf'), 'not a PDF');
  await assert.rejects(extractDocument(path.join(root, 'invalid.pdf')));
});

test('知识库创建、并发写入、修改、删除与重载保留数据，删除只影响本机正文', async t => {
  const { root, store } = await workspace(t);
  await store.createCollection({ name: '我的项目' });
  const id = store.snapshot().collections[0].id;
  await Promise.all([
    store.saveDocument({ collectionId: id, title: '甲', text: '甲项目的 MySQL 事务。' }),
    store.saveDocument({ collectionId: id, title: '乙', text: '乙项目的 Redis 缓存。' }),
  ]);
  const documents = store.snapshot().collections[0].documents;
  assert.equal(documents.length, 2);
  assert(!('text' in documents[0]));
  await store.saveDocument({ collectionId: id, documentId: documents[0].id, title: '甲更新', text: '甲项目事实已经更新。' });
  await store.updateCollection({ id, name: '项目资料', enabled: true });
  const restored = await KnowledgeStore.open(path.join(root, 'knowledge.json'));
  assert.equal(restored.snapshot().collections[0].name, '项目资料');
  assert.equal(restored.getDocument({ collectionId: id, documentId: documents[0].id }).text, '甲项目事实已经更新。');
  await assert.rejects(restored.deleteDocument({ collectionId: id, documentId: 'nonexistent' }), /文档不存在/);
  await restored.deleteDocument({ collectionId: id, documentId: documents[0].id });
  assert.equal(restored.snapshot().collections[0].documents.length, 1);
  const original = path.join(root, 'original.md'); await fs.writeFile(original, '保留原文件的资料。');
  await restored.importFile(id, original);
  await restored.deleteCollection(id);
  assert.equal(restored.snapshot().collections.length, 0);
  assert.equal(await fs.readFile(original, 'utf8'), '保留原文件的资料。');
});

test('首次有效导入自动建库，解析失败不创建空库，后续文件进入同一个库', async t => {
  const { root, store } = await workspace(t);
  const invalid = path.join(root, 'invalid.pdf'); await fs.writeFile(invalid, 'not a PDF');
  await assert.rejects(store.importFile(undefined, invalid));
  assert.equal(store.snapshot().collections.length, 0);
  const first = await store.importFile(undefined, path.join(__dirname, 'fixtures/knowledge/sample.pdf'));
  assert.equal(first.collections.length, 1); assert.equal(first.collections[0].name, '我的资料');
  const id = first.collections[0].id;
  await store.importFile(id, path.join(__dirname, 'fixtures/knowledge/sample.docx'));
  assert.equal(store.snapshot().collections.length, 1);
  assert.equal(store.snapshot().collections[0].documents.length, 2);
  await assert.rejects(store.importFile(undefined, path.join(__dirname, 'fixtures/knowledge/sample.pdf')), /请先选择/);
  assert.equal(store.snapshot().collections[0].documents.length, 2);
});

test('首次手动录入也能自动建库，正文无效时不留下空库', async t => {
  const { store } = await workspace(t);
  assert.throws(() => store.saveDocument({ title: '空资料', text: '' }), /不能为空/);
  assert.equal(store.snapshot().collections.length, 0);
  const saved = await store.saveDocument({ title: '我的项目介绍', text: '项目采用 Redis 缓存检索结果。' });
  assert.equal(saved.collections[0].name, '我的资料');
  assert.equal(saved.collections[0].documents[0].title, '我的项目介绍');
  assert.match(store.getDocument({ collectionId: saved.collections[0].id, documentId: saved.collections[0].documents[0].id }).text, /Redis/);
});

test('中文和英文术语检索提供真实来源，排除未勾选资料与知识库，遵守 topK', async t => {
  const { store } = await workspace(t);
  await store.createCollection({ name: '测试项目' }); const id = store.snapshot().collections[0].id;
  await store.saveDocument({ collectionId: id, title: '纸鹤项目', text: '纸鹤检索缓存有效期为47分钟，使用 Redis，代号 ORIGAMI-47。' });
  await store.saveDocument({ collectionId: id, title: '数据库', text: 'MySQL 事务隔离级别和 PostgreSQL 的 SQL 查询。' });
  await store.saveSettings({ enabled: true, topK: 1, strict: false });
  const hits = store.search('纸鹤的缓存有效期是多少？');
  assert.equal(hits.length, 1); assert.equal(hits[0].title, '纸鹤项目'); assert.match(hits[0].text, /47分钟/); assert.equal(hits[0].citation, '资料1');
  assert.equal(store.search('MySQL')[0].title, '数据库');
  assert.equal(store.search('夸克量子纠缠').length, 0);
  const firstId = store.snapshot().collections[0].documents[0].id;
  await store.setDocumentEnabled({ collectionId: id, documentId: firstId, enabled: false });
  assert.equal(store.search('ORIGAMI-47').length, 0);
  await store.updateCollection({ id, name: '测试项目', enabled: false });
  assert.equal(store.search('MySQL').length, 0);
  assert.throws(() => store.saveSettings({ enabled: true, topK: 11, strict: false }), /1–10/);
});

test('知识片段有重叠但不丢正文', () => {
  const text = '甲'.repeat(1000) + '乙'.repeat(1200), chunks = chunksOf(text);
  assert(chunks.every(chunk => chunk.text.length <= 900));
  assert.equal(chunks.map((chunk, index) => index ? chunk.text.slice(120) : chunk.text).join(''), text);
});

test('回答风格和已启用知识片段通过服务端上下文 HTTP 接口发送', async t => {
  const { store } = await workspace(t);
  await store.createCollection({ name: '资料' }); const id = store.snapshot().collections[0].id;
  await store.saveDocument({ collectionId: id, title: '纸鹤缓存', text: '纸鹤缓存有效期47分钟。' });
  await store.saveDocument({ collectionId: id, title: '未启用资料', text: '纸鹤缓存 secret-disabled-document。' });
  await store.setDocumentEnabled({ collectionId: id, documentId: store.snapshot().collections[0].documents[1].id, enabled: false });
  await store.saveSettings({ enabled: true, topK: 5, strict: true });
  const submitted = [];
  const server = http.createServer(async (request, response) => {
    const parts = []; for await (const part of request) parts.push(part);
    submitted.push({ route: request.url, body: JSON.parse(Buffer.concat(parts)) });
    if (request.url === '/v1/answer-context') {
      response.setHeader('Content-Type', 'application/json');
      response.end('{"contextId":"test-context","ready":true}');
      return;
    }
    response.setHeader('Content-Type', 'text/event-stream');
    response.end('data: {"type":"delta","delta":"47分钟[资料1]"}\n\ndata: {"type":"done"}\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  let answer = '';
  const connection = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'personal-test-key' };
  const context = { systemPrompt: '自然口述', styleName: '简短直答', knowledge: store.forServer() };
  await new ServerAnswers().answer(connection, context, '纸鹤缓存多久？', event => {
    if (event.type === 'delta') answer += event.delta;
  }, new AbortController().signal);
  assert.equal(answer, '47分钟[资料1]');
  assert.deepEqual(submitted.map(request => request.route), ['/v1/answer-context', '/v1/answers/stream']);
  assert.equal(submitted[0].body.systemPrompt, '自然口述');
  assert.equal(submitted[0].body.knowledge.strict, true);
  assert.match(submitted[0].body.knowledge.chunks[0].text, /47分钟/);
  assert.deepEqual(submitted[1].body, { question: '纸鹤缓存多久？', contextId: 'test-context' });
  assert(!JSON.stringify(submitted).includes('secret-disabled-document'));
});
