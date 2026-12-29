// A single isolated native decoder handles both capture sources in arrival order.
const { createRecognizer, recognize } = require('./local-asr.cjs');
const [directory, binding] = process.argv.slice(2);
const port = process.parentPort;
try {
  const recognizer = createRecognizer(require(binding), directory);
  port.on('message', ({ data: { id, pcm, hotwords } }) => {
    try {
      port.postMessage({ id, result: recognize(recognizer, new Int16Array(pcm), hotwords) });
    } catch (error) {
      console.error('Local recognition failed', error.message);
      port.postMessage({ id, error: '本机语音识别失败，请检查模型文件和音频' });
    }
  });
  port.postMessage({ ready: true });
} catch (error) {
  console.error('Local model initialization failed', error.message);
  port.postMessage({ error: error.code === 'MODULE_NOT_FOUND' ? '语音推理库未安装' : error.message });
}
