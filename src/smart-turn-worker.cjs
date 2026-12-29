const { createRequire } = require('node:module');
const path = require('node:path');
const [model, modulesRoot] = process.argv.slice(2);
const port = process.parentPort;

async function start() {
  const load = createRequire(path.join(modulesRoot, 'package.json'));
  const ort = load('onnxruntime-node');
  const { createSmartTurnDetector } = load('@timstewartj/smart-turn');
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['cpu'], intraOpNumThreads: 2, interOpNumThreads: 1,
  });
  const detector = createSmartTurnDetector({ Tensor: ort.Tensor, session });
  port.on('message', async ({ data: { id, pcm } }) => {
    try {
      const samples = Float32Array.from(new Int16Array(pcm), sample => sample / 32768);
      const { probability } = await detector.predict(samples);
      port.postMessage({ id, result: probability });
    } catch (error) {
      console.error('Smart Turn inference failed', error.message);
      port.postMessage({ id, error: 'Smart Turn 断句失败' });
    }
  });
  port.postMessage({ ready: true });
}

start().catch(error => {
  console.error('Smart Turn initialization failed', error.message);
  port.postMessage({ error: 'Smart Turn 模型加载失败' });
});
