const { build } = require('../package.json');

module.exports = {
  ...build,
  appId: 'com.interviewmate.standalone',
  productName: 'InterviewMate Local',
  extraMetadata: { standalone: true, productName: 'InterviewMate Local' },
  electronDist: 'node_modules/electron/dist',
  directories: { output: 'dist/local-lite' },
  extraFiles: [
    { from: 'docs/standalone-client.md', to: '使用说明.txt' },
    { from: 'docs/个人资料模板.md', to: '个人资料模板.md' },
  ],
  extraResources: [
    { from: 'node_modules/pdfjs-dist/cmaps', to: 'cmaps' },
    { from: 'build/local-licenses', to: 'licenses' },
    { from: 'node_modules/sherpa-onnx-node', to: 'node_modules/sherpa-onnx-node' },
    { from: 'node_modules/sherpa-onnx-win-x64', to: 'node_modules/sherpa-onnx-win-x64' },
  ],
};
