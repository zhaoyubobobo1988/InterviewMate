const fs = require('node:fs/promises');
const path = require('node:path');
const { ANSWER_SKILLS, resolveSystemPrompt } = require('./answer-skills.cjs');
const { knowledgeMessages } = require('./knowledge.cjs');

const SAMPLE_RATE = 16000;
const MAX_AUDIO_BYTES = SAMPLE_RATE * 2 * 30;
const DEFAULT_CONFIG = {
  asr: { baseUrl: '', model: '', apiKey: '', hotwords: '' },
  ai: { baseUrl: '', model: '', apiKey: '', mode: 'direct' },
  practice: {
    silenceMs: 500, threshold: 0.015, autoAsk: false, answerSkill: 'interview',
    systemPrompt: '你是一位面试练习教练。请用中文直接回答问题，先给结论，再解释关键思路。涉及经历时不要编造用户背景。',
  },
};

function normalizeHotwords(value = '') {
  if (typeof value !== 'string' || value.length > 3000 || value.includes('\0')) throw new Error('识别热词应为不超过 3000 字符的文字');
  const words = [], seen = new Set();
  for (const item of value.normalize('NFKC').split(/[\r\n,，;；]+/)) {
    const word = item.trim(), key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    if (word.length > 80) throw new Error('每个识别热词不能超过 80 字符');
    seen.add(key); words.push(word);
  }
  if (words.length > 100) throw new Error('识别热词最多填写 100 个，请保留当前需要的专业术语');
  return words.join('\n');
}

function validateConfig(input) {
  if (!input || typeof input !== 'object') throw new Error('配置必须是对象');
  const result = {};
  for (const kind of ['asr', 'ai']) {
    const value = input[kind];
    if (!value || typeof value !== 'object') throw new Error(`缺少 ${kind} 配置`);
    const provider = {};
    for (const [key, max] of [['baseUrl', 2048], ['model', 256], ['apiKey', 4096]]) {
      if (typeof value[key] !== 'string' || value[key].length > max || /[\r\n\0]/.test(value[key])) throw new Error(`${kind}.${key} 格式不正确`);
      provider[key] = value[key].trim();
    }
    if (provider.baseUrl) {
      let url;
      try { url = new URL(provider.baseUrl); } catch { throw new Error(`${kind} 接口地址不是有效 URL`); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`${kind} 接口地址仅支持 HTTP(S)，密钥请单独填写`);
      provider.baseUrl = provider.baseUrl.replace(/\/+$/, '');
    }
    if (kind === 'asr') provider.hotwords = normalizeHotwords(value.hotwords);
    if (kind === 'ai') {
      provider.mode = value.mode ?? 'direct';
      if (!['direct', 'server'].includes(provider.mode)) throw new Error('请选择有效的回答模式');
    }
    result[kind] = provider;
  }
  if (result.ai.mode === 'server' && result.asr.baseUrl && result.ai.baseUrl && result.asr.baseUrl !== result.ai.baseUrl) throw new Error('服务端回答模式的识别和回答地址应为同一个 InterviewMate 服务');
  const p = input.practice;
  if (!p || !Number.isInteger(p.silenceMs) || p.silenceMs < 250 || p.silenceMs > 2000) throw new Error('断句静音窗口应为 250–2000 毫秒');
  if (typeof p.threshold !== 'number' || !Number.isFinite(p.threshold) || p.threshold < 0.001 || p.threshold > 0.2) throw new Error('音量阈值应为 0.001–0.2');
  if (typeof p.autoAsk !== 'boolean' || typeof p.systemPrompt !== 'string' || p.systemPrompt.length > 12000) throw new Error('练习配置格式不正确');
  const answerSkill = p.answerSkill === undefined ? 'custom' : p.answerSkill;
  if (!ANSWER_SKILLS.some(skill => skill.id === answerSkill)) throw new Error('请选择有效的回答风格 Skill');
  result.practice = { silenceMs: p.silenceMs, threshold: p.threshold, autoAsk: p.autoAsk, answerSkill, systemPrompt: p.systemPrompt };
  return result;
}

async function loadConfig(file) {
  try { return validateConfig(JSON.parse(await fs.readFile(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return structuredClone(DEFAULT_CONFIG);
    throw new Error(`无法读取本地配置：${error.message}`);
  }
}

async function saveConfig(file, config) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

function publicConfig(config) {
  return {
    ...config,
    asr: { ...config.asr, apiKey: '', hasKey: Boolean(config.asr.apiKey), ready: Boolean(config.asr.baseUrl && config.asr.model) },
    ai: { ...config.ai, apiKey: '', hasKey: Boolean(config.ai.apiKey), ready: Boolean(config.ai.baseUrl && config.ai.model) },
  };
}

function pcmToWav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function headers(provider) {
  return provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {};
}

async function transcribe(provider, pcm, signal) {
  if (!provider.baseUrl || !provider.model) throw new Error('语音识别接口尚未配置；本地采音仍可使用');
  const body = new FormData();
  body.append('model', provider.model);
  body.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'speech.wav');
  body.append('response_format', 'json');
  if (provider.hotwords) body.append('prompt', `The following words may appear in the audio: ${provider.hotwords.split('\n').join(', ')}`);
  const response = await fetch(`${provider.baseUrl}/audio/transcriptions`, { method: 'POST', headers: headers(provider), body, signal });
  if (!response.ok) {
    let message;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const error = await response.json();
      message = error.detail?.message;
    }
    throw new Error(`语音识别接口返回 HTTP ${response.status}${typeof message === 'string' ? `：${message}` : ''}`);
  }
  const data = await response.json();
  if (typeof data.text !== 'string') throw new Error('语音识别接口没有返回 text 字段，请核对接口协议');
  return data.text;
}

async function streamAnswer(provider, question, systemPrompt, onDelta, signal, knowledge) {
  if (!provider.baseUrl || !provider.model) throw new Error('AI 接口尚未配置，请先填写接口地址和模型名');
  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST', signal,
    headers: { ...headers(provider), 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: provider.model, stream: true, messages: knowledgeMessages(question, systemPrompt, knowledge) }),
  });
  if (!response.ok) throw new Error(`AI 接口返回 HTTP ${response.status}`);
  if (!response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('AI 接口未返回 SSE 流，请核对是否兼容 Chat Completions');
  const decoder = new TextDecoder();
  let buffer = '', complete = false;
  function event(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') { complete = true; return; }
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error('模型返回流式错误，请检查模型配置或服务端日志');
    const choice = chunk.choices?.[0];
    if (typeof choice?.delta?.content === 'string' && choice.delta.content.length > 0) onDelta(choice.delta.content);
    if (choice?.finish_reason) complete = true;
  }
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      event(buffer.slice(0, match.index));
      buffer = buffer.slice(match.index + match[0].length);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) event(buffer);
  if (!complete) throw new Error('答案流提前结束，未收到完成标记');
}

module.exports = { SAMPLE_RATE, MAX_AUDIO_BYTES, DEFAULT_CONFIG, ANSWER_SKILLS, resolveSystemPrompt, normalizeHotwords, validateConfig, loadConfig, saveConfig, publicConfig, pcmToWav, transcribe, streamAnswer };
