const path = require('node:path');
const { installModel } = require('../src/model-installer.cjs');

const parent = path.join(__dirname, '..', 'local-data', 'standalone-models');
installModel(parent, {
  file: process.argv[2],
  progress({ phase, percent }) {
    if (percent === undefined || percent % 10 === 0) console.log(phase + (percent === undefined ? '' : ' ' + percent + '%'));
  },
}).then(() => console.log('模型已就绪，可以运行 npm run start:local'))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
