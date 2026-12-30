const { build } = require('../package.json');

module.exports = {
  ...build,
  appId: 'com.interviewmate.standalone',
  productName: 'InterviewMate Local',
  win: { ...build.win, icon: 'src/assets/interviewmate-local.ico' },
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
    { from: 'node_modules/@timstewartj/smart-turn', to: 'node_modules/@timstewartj/smart-turn' },
    { from: 'node_modules/onnxruntime-common', to: 'node_modules/onnxruntime-common', filter: ['package.json', 'dist/**/*'] },
    { from: 'node_modules/onnxruntime-node', to: 'node_modules/onnxruntime-node',
      filter: ['package.json', 'dist/**/*', 'bin/napi-v6/win32/x64/*'] },
  ],
};
