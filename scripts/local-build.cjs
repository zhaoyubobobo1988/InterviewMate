const { build } = require('../package.json');
const { MODEL_DIRECTORY, MODEL_FILES } = require('../src/local-asr.cjs');
const path = require('node:path');
const fs = require('node:fs');

const model = 'standalone-models/' + MODEL_DIRECTORY;
if (!MODEL_FILES.every(file => fs.existsSync(path.join('local-data', model, file)))) {
  throw new Error('请先运行 npm run model:install 安装本机语音模型');
}
module.exports = {
  ...build,
  appId: 'com.interviewmate.standalone',
  productName: 'InterviewMate Local',
  extraMetadata: { standalone: true, productName: 'InterviewMate Local' },
  electronDist: 'node_modules/electron/dist',
  directories: { output: 'dist/local' },
  extraFiles: [
    { from: 'docs/standalone-client.md', to: '使用说明.txt' },
    { from: 'docs/个人资料模板.md', to: '个人资料模板.md' },
  ],
  extraResources: [
    { from: 'local-data/' + model, to: model, filter: ['*.onnx', 'tokenizer/**/*', 'README.md'] },
    { from: 'build/local-licenses', to: 'licenses' },
    { from: 'node_modules/sherpa-onnx-node', to: 'node_modules/sherpa-onnx-node' },
    { from: 'node_modules/sherpa-onnx-win-x64', to: 'node_modules/sherpa-onnx-win-x64' },
  ],
};
