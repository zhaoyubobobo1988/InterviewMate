const { createHash } = require('node:crypto');
const { pcmToWav } = require('./core.cjs');

async function checked(response) {
  if (response.ok) return response;
  let detail;
  if (response.headers.get('content-type')?.includes('application/json')) detail = (await response.json()).detail;
  const error = new Error(`回答服务返回 HTTP ${response.status}${typeof detail?.message === 'string' ? `：${detail.message}` : ''}`);
  error.code = detail?.code;
  throw error;
}

async function readEvents(response, onEvent) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('回答服务未返回 SSE 流');
  const decoder = new TextDecoder();
  let buffer = '', complete = false;
  function event(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    const value = JSON.parse(data);
    if (value.type === 'error') throw new Error(value.message || '服务端回答失败');
    if (complete) throw new Error('回答完成后收到了额外事件');
    if (value.type === 'done') complete = true;
    onEvent(value);
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        event(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) event(buffer);
    if (!complete) throw new Error('回答流提前结束，未收到完成标记');
  } finally { await reader.cancel(); reader.releaseLock(); }
}

class ServerAnswers {
  constructor() { this.cached = undefined; }

  async context(provider, payload, signal, refresh = false) {
    const body = JSON.stringify(payload);
    const fingerprint = createHash('sha256').update(JSON.stringify(provider)).update(body).digest('hex');
    if (refresh || this.cached?.fingerprint !== fingerprint) {
      const cached = { fingerprint };
      this.cached = cached;
      cached.promise = (async () => {
        const response = await checked(await fetch(`${provider.baseUrl}/answer-context`, {
          method: 'POST', signal, headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' }, body,
        }));
        const value = await response.json();
        if (typeof value.contextId !== 'string' || !value.ready) throw new Error('服务端回答尚未就绪');
        return value.contextId;
      })();
      cached.promise.catch(() => { if (this.cached === cached) this.cached = undefined; });
    }
    return this.cached.promise;
  }

  async run(provider, payload, endpoint, makeBody, onEvent, signal) {
    let contextId = await this.context(provider, payload, signal);
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { body, contentType } = makeBody(contextId);
      try {
        response = await checked(await fetch(`${provider.baseUrl}/${endpoint}`, {
          method: 'POST', signal,
          headers: { Authorization: `Bearer ${provider.apiKey}`, ...(contentType ? { 'Content-Type': contentType } : {}) }, body,
        }));
        break;
      } catch (error) {
        // This response guarantees no recognition or model call has started.
        if (attempt || error.code !== 'answer_context_missing') throw error;
        contextId = await this.context(provider, payload, signal, true);
      }
    }
    await readEvents(response, onEvent);
  }

  answer(provider, payload, question, onEvent, signal) {
    return this.run(provider, payload, 'answers', contextId => ({
      body: JSON.stringify({ question, contextId }), contentType: 'application/json',
    }), onEvent, signal);
  }

  voice(provider, payload, pcm, onEvent, signal) {
    return this.run(provider, payload, 'audio/answers', contextId => {
      const body = new FormData();
      body.append('contextId', contextId);
      body.append('model', provider.model);
      body.append('file', new Blob([pcmToWav(pcm)], { type: 'audio/wav' }), 'speech.wav');
      body.append('response_format', 'json');
      if (provider.hotwords) body.append('prompt', `The following words may appear in the audio: ${provider.hotwords.split('\n').join(', ')}`);
      return { body };
    }, onEvent, signal);
  }
}

module.exports = { ServerAnswers, readEvents };
