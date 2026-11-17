const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { loadConfig, transcribe, SAMPLE_RATE, MAX_AUDIO_BYTES } = require('../src/core.cjs');

(async () => {
  const root = path.resolve(__dirname, '..');
  const file = path.join(root, 'tests', 'fixtures', 'question-1.wav');
  const config = await loadConfig(path.join(root, 'local-data', 'config.local.json'));
  if (!config.asr.apiKey) throw new Error('请先在本地配置语音识别 API Key');
  const wav = await fs.readFile(file);
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('测试音频不是有效 WAV');
  let format, pcm;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const type = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > wav.length) throw new Error('测试 WAV 数据块不完整');
    if (type === 'fmt ') {
      if (size < 16) throw new Error('测试 WAV 格式块不完整');
      format = { encoding: wav.readUInt16LE(start), channels: wav.readUInt16LE(start + 2), rate: wav.readUInt32LE(start + 4), bits: wav.readUInt16LE(start + 14) };
    }
    if (type === 'data') pcm = wav.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!format || format.encoding !== 1 || format.channels !== 1 || format.rate !== SAMPLE_RATE || format.bits !== 16 || !pcm?.length || pcm.length % 2 || pcm.length > MAX_AUDIO_BYTES) throw new Error('测试音频需要为 30 秒内的 16 kHz 单声道 Int16 PCM WAV');
  const startedAt = new Date().toISOString(), start = performance.now();
  const text = await transcribe(config.asr, pcm, AbortSignal.timeout(60000));
  if (!text.trim()) throw new Error('识别完成，但没有返回文字');
  const result = {
    startedAt, endpoint: config.asr.baseUrl, model: config.asr.model,
    audioFile: path.relative(root, file), durationMs: Math.round(pcm.length / (SAMPLE_RATE * 2) * 1000),
    referenceText: '请解释 Python 中列表和元组的区别。', text,
    elapsedMs: Math.round(performance.now() - start), completed: true,
  };
  await fs.mkdir(path.join(root, 'logs'), { recursive: true });
  await fs.writeFile(path.join(root, 'logs', 'asr-live-test.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(`语音识别测试未通过：${error.message}`); process.exitCode = 1; });
