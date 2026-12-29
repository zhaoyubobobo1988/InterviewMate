const fs = require('node:fs/promises');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');

const MAX_FILE_BYTES = 32 * 1024 * 1024;

async function readPdf(bytes) {
  const { extractText } = await import('unpdf');
  let pages;
  try {
    // CJK fonts without a ToUnicode map need Adobe CMaps. Never fetch font data over the network.
    const directory = workerData.cMaps ?? path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'cmaps');
    ({ text: pages } = await extractText({ data: new Uint8Array(bytes), cMapUrl: directory + '/', useWorkerFetch: false }));
  } catch (error) {
    throw new Error(error.name === 'PasswordException' ? '请先解除 PDF 密码保护' : 'PDF 无法读取，请检查文件是否完整', { cause: error });
  }
  const sections = [];
  const empty = [];
  pages.forEach((page, index) => {
    if (page.trim()) sections.push('## 第 ' + (index + 1) + ' 页\n' + page.trim());
    else empty.push(index + 1);
  });
  if (!sections.length) throw new Error('未找到 PDF 文字层，扫描件请先做 OCR');
  return { text: sections.join('\n\n'), skippedPages: empty };
}

// Read only the main document XML. Ignore links, embedded media, macros and deleted text.
async function readDocx(bytes) {
  const JSZip = require('jszip');
  const { SaxesParser } = require('saxes');
  let entry;
  try { entry = (await JSZip.loadAsync(bytes)).file('word/document.xml'); }
  catch (cause) { throw new Error('DOCX 无法读取，请检查文件或解除密码保护', { cause }); }
  if (!entry) throw new Error('DOCX 中没有正文');
  const lines = [];
  const rows = [], cells = [];
  let paragraph = '', heading = false, inText = false, deleted = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('不支持带 DTD 的文档'); });
  parser.on('opentag', tag => {
    switch (tag.local) {
      case 'del': deleted++; break;
      case 'tr': rows.push([]); break;
      case 'tc': cells.push([]); break;
      case 'p': paragraph = ''; heading = false; break;
      case 'pStyle': heading = /^(heading|title|标题)/i.test(tag.attributes['w:val']?.value); break;
      case 't': inText = true; break;
      case 'tab': paragraph += '\t'; break;
      case 'br': paragraph += '\n'; break;
    }
  });
  parser.on('text', value => { if (inText && !deleted) paragraph += value; });
  parser.on('closetag', tag => {
    switch (tag.local) {
      case 'del': deleted--; break;
      case 't': inText = false; break;
      case 'p':
        if (paragraph.trim()) (cells.at(-1) ?? lines).push((heading ? '## ' : '') + paragraph.trim());
        break;
      case 'tc': rows.at(-1).push(cells.pop().join(' ')); break;
      case 'tr': {
        const row = rows.pop();
        if (row.some(Boolean)) (cells.at(-1) ?? lines).push(row.join(' | '));
        break;
      }
    }
  });
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  await new Promise((resolve, reject) => {
    const stream = entry.internalStream('uint8array');
    stream.on('data', chunk => {
      size += chunk.byteLength;
      if (size > MAX_FILE_BYTES) {
        stream.pause();
        reject(new Error('DOCX 解压后的 XML 正文超过 32 MiB'));
        return;
      }
      try { parser.write(decoder.decode(chunk, { stream: true })); }
      catch (error) { stream.pause(); reject(error); }
    });
    stream.on('error', reject).on('end', resolve).resume();
  });
  parser.write(decoder.decode()).close();
  if (!lines.length) throw new Error('DOCX 没有可读取的文字或表格');
  return { text: lines.join('\n') };
}

async function readFiles({ files, extensions, budget }) {
  const documents = [], warnings = [];
  for (const file of files) {
    const name = path.basename(file);
    const suffix = path.extname(file).slice(1).toLowerCase();
    if (!extensions.includes(suffix)) throw new Error(name + ' · 仅支持 PDF、DOCX 和 Markdown 文件');
    const info = await fs.stat(file);
    if (!info.isFile()) throw new Error(name + ' · 请选择文件');
    if (info.size > MAX_FILE_BYTES) throw new Error(name + ' · 单个文件不能超过 32 MiB');
    const bytes = await fs.readFile(file);
    let result;
    try {
      if (suffix === 'pdf') result = await readPdf(bytes);
      else if (suffix === 'docx') result = await readDocx(bytes);
      else {
        try { result = { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
        catch (cause) { throw new Error('请先将 Markdown 另存为 UTF-8 编码', { cause }); }
      }
    } catch (cause) { throw new Error(name + ' · ' + cause.message, { cause }); }
    if (result.skippedPages?.length) warnings.push(name + ' 有 ' + result.skippedPages.length + ' 页未提取到文字，请核对原文');
    budget -= Buffer.byteLength(result.text);
    if (budget < 0) throw new Error('导入正文合计不能超过 1 MiB');
    documents.push({ name, text: result.text });
  }
  return { documents, warnings };
}

readFiles(workerData).then(result => parentPort.postMessage(result));
