const path = require('node:path');
const lite = require('./local-lite-build.cjs');
const { MODEL_DIRECTORY, hasModel } = require('../src/local-asr.cjs');

const model = 'standalone-models/' + MODEL_DIRECTORY;
if (!hasModel(path.join('local-data', model))) {
  throw new Error('请先运行 npm run model:install 安装本机语音模型');
}
module.exports = {
  ...lite,
  directories: { output: 'dist/local' },
  extraResources: [
    ...lite.extraResources,
    { from: 'local-data/' + model, to: model, filter: ['*.onnx', 'tokenizer/**/*', 'README.md'] },
  ],
};
