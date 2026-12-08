const { createHash } = require('node:crypto');
const { headers: serviceHeaders } = require('./core.cjs');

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
  let buffer = '';
  function event(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    const value = JSON.parse(data);
    if (value.type === 'error') {
      const error = new Error(value.message || '服务端回答失败');
      error.code = value.code;
      throw error;
    }
    onEvent(value);
    return value.type === 'done';
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(cause => {
        if (cause.name === 'AbortError') throw cause;
        const error = new Error('回答流连接中断', { cause });
        error.code = 'answer_stream_interrupted';
        throw error;
      });
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        if (event(buffer.slice(0, match.index))) return;
        buffer = buffer.slice(match.index + match[0].length);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() && event(buffer)) return;
    const error = new Error('回答流提前结束，未收到完成标记');
    error.code = 'answer_stream_incomplete';
    throw error;
  } finally {
    // A stream that already errored can reject cancellation with the same error.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

class ServerAnswers {
  constructor(fetchService = fetch) {
    this.fetchService = fetchService;
    this.cached = undefined;
    this.legacyAnswerBaseUrl = undefined;
  }

  async context(provider, payload, staleId) {
    const body = JSON.stringify(payload);
    const fingerprint = createHash('sha256').update(JSON.stringify(provider)).update(body).digest('hex');
    if (this.cached?.fingerprint !== fingerprint || (staleId && this.cached.id === staleId)) {
      const cached = { fingerprint };
      this.cached = cached;
      cached.promise = (async () => {
        const response = await checked(await this.fetchService(`${provider.baseUrl}/answer-context`, {
          method: 'POST', signal: AbortSignal.timeout(30000), headers: { ...serviceHeaders(provider), 'Content-Type': 'application/json' }, body,
        }));
        const value = await response.json();
        if (typeof value.contextId !== 'string' || !value.ready) throw new Error('服务端回答尚未就绪');
        cached.id = value.contextId;
        return cached.id;
      })();
      cached.promise.catch(() => { if (this.cached === cached) this.cached = undefined; });
    }
    return this.cached.promise;
  }

  async answer(provider, payload, question, onEvent, signal, ids = {}, useServerKnowledge = false) {
    signal.throwIfAborted();
    const headers = { ...serviceHeaders(provider), 'Content-Type': 'application/json' };
    const send = (route, body) => this.fetchService(provider.baseUrl + route, {
      method: 'POST', signal, headers, body: JSON.stringify(body),
    });
    const deliver = event => {
      if (ids.question_id && event.question_id !== ids.question_id) throw new Error('回答的题目编号不匹配');
      onEvent(event);
    };
    if (provider.interviewId) {
      const { systemPrompt, styleName } = payload;
      const response = await checked(await send('/answers/stream', {
        question, ...ids, settings: { systemPrompt, styleName },
        ...(useServerKnowledge ? { knowledge_mode: 'server' } : {}),
      }));
      return readEvents(response, deliver);
    }

    let contextId = await this.context(provider, payload);
    let legacy = this.legacyAnswerBaseUrl === provider.baseUrl;
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      try {
        const body = { question, contextId };
        const current = useServerKnowledge ? { ...body, ...ids, knowledge_mode: 'server' } : { ...body, ...ids };
        const legacyBody = useServerKnowledge ? current : body;
        let upstream = legacy ? await send('/answers', legacyBody) : await send('/answers/stream', current);
        if (!legacy && upstream.status === 404) {
          // The production endpoint uses the earlier SSE route and request schema.
          await upstream.body?.cancel();
          legacy = true;
          upstream = await send('/answers', legacyBody);
        }
        response = await checked(upstream);
        if (legacy) this.legacyAnswerBaseUrl = provider.baseUrl;
        break;
      } catch (error) {
        // A missing context is rejected before the upstream model is called.
        if (attempt || error.code !== 'answer_context_missing') throw error;
        contextId = await this.context(provider, payload, contextId);
      }
    }
    await readEvents(response, legacy ? onEvent : deliver);
  }
}

module.exports = { ServerAnswers, readEvents };
