const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { extractDocument } = require('../src/knowledge.cjs');

app.whenReady().then(async () => {
  const results = [];
  for (const [file, expected] of [['sample.pdf', /47 days/], ['sample.docx', /纸鹤.*47分钟/]]) {
    const parsed = await extractDocument(path.join(__dirname, '../tests/fixtures/knowledge', file));
    assert.match(parsed.text, expected);
    results.push({ file, format: parsed.format, text: parsed.text });
  }
  const report = { testedAt: new Date().toISOString(), electron: process.versions.electron, node: process.versions.node, results };
  await fs.mkdir(path.join(__dirname, '../logs'), { recursive: true });
  await fs.writeFile(path.join(__dirname, '../logs/knowledge-runtime-test.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  app.quit();
}).catch(error => { console.error(error.message); app.exit(1); });
