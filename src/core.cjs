const fs = require('node:fs/promises');
const path = require('node:path');
const { ANSWER_SKILLS, resolveSystemPrompt } = require('./answer-skills.cjs');

const SAMPLE_RATE = 16000;
const MAX_AUDIO_BYTES = SAMPLE_RATE * 2 * 300;
const DEFAULT_CONFIG = {
  asr: { baseUrl: 'http://127.0.0.1:18085/v1', model: 'Qwen/Qwen3-ASR-1.7B', apiKey: '', hotwords: '' },
  practice: {
    silenceMs: 500, threshold: 0.015, autoAsk: false, answerSkill: 'interview', serverKnowledge: false,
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

function validateService(value) {
  if (!value || typeof value !== 'object') throw new Error('缺少 InterviewMate 服务配置');
  const service = {};
  for (const [key, label, limit] of [['baseUrl', '服务地址', 2048], ['model', '转写模型名', 256], ['apiKey', '个人访问密钥', 4096]]) {
    if (typeof value[key] !== 'string' || value[key].length > limit || /[\r\n\0]/.test(value[key])) throw new Error(`${label}格式不正确`);
    service[key] = value[key].trim();
  }
  if (service.baseUrl) {
    let url;
    try { url = new URL(service.baseUrl); } catch { throw new Error('服务地址不是有效 URL'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务地址仅支持 HTTP(S)，密钥请单独填写');
    service.baseUrl = service.baseUrl.replace(/\/+$/, '');
  }
  service.hotwords = normalizeHotwords(value.hotwords);
  return service;
}

function validateConfig(input) {
  if (!input || typeof input !== 'object') throw new Error('配置必须是对象');
  const asr = validateService(input.asr);
  const p = input.practice;
  if (!p || !Number.isInteger(p.silenceMs) || p.silenceMs < 250 || p.silenceMs > 2000) throw new Error('断句静音窗口应为 250–2000 毫秒');
  if (typeof p.threshold !== 'number' || !Number.isFinite(p.threshold) || p.threshold < 0.001 || p.threshold > 0.2) throw new Error('音量阈值应为 0.001–0.2');
  if (typeof p.autoAsk !== 'boolean' || typeof p.systemPrompt !== 'string' || p.systemPrompt.length > 12000) throw new Error('练习配置格式不正确');
  const answerSkill = p.answerSkill === undefined ? 'custom' : p.answerSkill;
  if (!ANSWER_SKILLS.some(skill => skill.id === answerSkill)) throw new Error('请选择有效的回答风格 Skill');
  return { asr, practice: { silenceMs: p.silenceMs, threshold: p.threshold, autoAsk: p.autoAsk, answerSkill, systemPrompt: p.systemPrompt, serverKnowledge: p.serverKnowledge === true } };
}

async function loadConfig(file, { saveMigration = false } = {}) {
  try {
    const input = JSON.parse(await fs.readFile(file, 'utf8'));
    const config = validateConfig(input);
    if (!Object.hasOwn(input, 'ai')) return config;

    const { asr } = config;
    const defaults = DEFAULT_CONFIG.asr;
    if (input.ai?.mode === 'server') {
      const formerAnswer = validateService({ ...input.ai, model: defaults.model });
      const baseUrl = asr.baseUrl || formerAnswer.baseUrl;
      const asrKey = asr.baseUrl ? asr.apiKey : '';
      const answerKey = formerAnswer.baseUrl === baseUrl ? formerAnswer.apiKey : '';
      config.asr = { baseUrl: baseUrl || defaults.baseUrl, model: asr.model || defaults.model, apiKey: baseUrl ? asrKey || answerKey : '', hotwords: asr.hotwords };
    } else if (asr.baseUrl !== defaults.baseUrl) {
      // Older direct configurations may point to a cloud transcription provider.
      config.asr = { ...defaults, hotwords: asr.hotwords };
    } else {
      asr.model ||= defaults.model;
    }
    if (saveMigration) await saveConfig(file, config);
    return config;
  }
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

function hasServiceConfig({ baseUrl, model, apiKey }) {
  return Boolean(baseUrl && model && apiKey);
}

function publicConfig({ asr, practice }) {
  return { asr: { ...asr, apiKey: '', hasKey: Boolean(asr.apiKey), ready: hasServiceConfig(asr) }, practice };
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
  const result = provider.apiKey ? { Authorization: 'Bearer ' + provider.apiKey } : {};
  if (provider.interviewId) result['X-Interview-Session-Id'] = provider.interviewId;
  return result;
}

async function transcribeResult(provider, pcm, signal, questionId, fetchService = fetch) {
  if (!provider.baseUrl || !provider.model) throw new Error('语音识别接口尚未配置；本地采音仍可使用');
  const body = new FormData();
  body.append('model', provider.model);
  body.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'speech.wav');
  body.append('response_format', 'json');
  if (questionId) body.append('question_id', questionId);
  if (provider.hotwords) body.append('prompt', `The following words may appear in the audio: ${provider.hotwords.split('\n').join(', ')}`);
  const response = await fetchService(`${provider.baseUrl}/audio/transcriptions`, { method: 'POST', headers: headers(provider), body, signal });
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
  // The deployed HTTP endpoint returns a request ID without echoing the question ID.
  if (questionId && (typeof data.request_id !== 'string' ||
      (Object.hasOwn(data, 'question_id') && data.question_id !== questionId))) {
    throw new Error('语音识别返回的题目编号不匹配，请检查服务端版本');
  }
  return data;
}

async function transcribe(provider, pcm, signal) {
  return (await transcribeResult(provider, pcm, signal)).text;
}

module.exports = { SAMPLE_RATE, MAX_AUDIO_BYTES, DEFAULT_CONFIG, ANSWER_SKILLS, resolveSystemPrompt, normalizeHotwords, validateConfig, loadConfig, saveConfig, hasServiceConfig, publicConfig, headers, pcmToWav, transcribe, transcribeResult };
