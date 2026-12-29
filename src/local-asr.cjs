const fs = require('node:fs');
const path = require('node:path');
const { availableParallelism } = require('node:os');
const { SAMPLE_RATE } = require('./core.cjs');

const MODEL_DIRECTORY = 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25';
const MODEL_FILES = [
  'conv_frontend.onnx', 'encoder.int8.onnx', 'decoder.int8.onnx',
  'tokenizer/vocab.json', 'tokenizer/merges.txt', 'tokenizer/tokenizer_config.json',
];

function hasModel(directory) {
  return MODEL_FILES.every(file => fs.existsSync(path.join(directory, file)));
}

function checkHotwords(hotwords) {
  // Reserve decoder positions for the 28 s of audio and the generated text.
  // A UTF-8 byte is an upper bound of one byte-pair token.
  if (Buffer.byteLength(hotwords) > 256) throw new Error('本机热词最多 256 个 UTF-8 字节，请只保留本场需要的术语');
}

// Split long recordings near a quiet stretch without dropping or duplicating samples.
function* audioChunks(pcm) {
  const limit = SAMPLE_RATE * 28;
  const windowSize = SAMPLE_RATE / 20;
  let start = 0;
  while (pcm.length - start > limit) {
    let cut = start + limit, quietest = Infinity;
    for (let end = cut; end > start + limit - SAMPLE_RATE * 3; end -= windowSize) {
      let energy = 0;
      for (let i = end - windowSize; i < end; ++i) energy += pcm[i] * pcm[i];
      if (energy < quietest) { cut = end; quietest = energy; }
    }
    yield pcm.subarray(start, cut);
    start = cut;
  }
  yield pcm.subarray(start);
}

function createRecognizer(sherpa, directory) {
  if (!hasModel(directory)) {
    throw new Error('缺少 Qwen3-ASR 模型，请检查本机版资源或运行 npm run model:install');
  }
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
    modelConfig: {
      provider: 'cpu', numThreads: Math.min(4, availableParallelism()),
      qwen3Asr: {
        convFrontend: path.join(directory, 'conv_frontend.onnx'),
        encoder: path.join(directory, 'encoder.int8.onnx'),
        decoder: path.join(directory, 'decoder.int8.onnx'),
        tokenizer: path.join(directory, 'tokenizer'),
        maxTotalLen: 1024, maxNewTokens: 320, temperature: 1e-6,
      },
    },
  });
}

function recognize(recognizer, pcm, hotwords) {
  const parts = [];
  let language;
  for (const chunk of audioChunks(pcm)) {
    if (!chunk.some(sample => sample !== 0)) continue;
    const stream = recognizer.createStream();
    if (hotwords) stream.setOption('hotwords', hotwords.replaceAll('\n', ','));
    stream.acceptWaveform({ samples: Float32Array.from(chunk, sample => sample / 32768), sampleRate: SAMPLE_RATE });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    if (result.text.trim()) {
      parts.push(result.text.trim());
      language ||= result.lang;
    }
  }
  return { text: parts.join(' '), language };
}

module.exports = { MODEL_DIRECTORY, MODEL_FILES, hasModel, checkHotwords, audioChunks, createRecognizer, recognize };
