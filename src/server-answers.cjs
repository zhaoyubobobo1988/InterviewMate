const { headers: serviceHeaders } = require('./core.cjs');

async function checked(response) {
  if (response.ok) return response;
  let detail;
  if (response.headers.get('content-type')?.includes('application/json')) detail = (await response.json()).detail;
  const error = new Error(`回答服务返回 HTTP ${response.status}${typeof detail?.message === 'string' ? `：${detail.message}` : ''}`);
  error.code = detail?.code;
  throw error;
}

async function readSseData(response, onData) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) throw new Error('回答服务未返回 SSE 流');
  const decoder = new TextDecoder();
  let buffer = '';
  function event(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (data) return onData(data);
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

function readEvents(response, onEvent) {
  return readSseData(response, data => {
    const value = JSON.parse(data);
    if (value.type === 'error') {
      const error = new Error(value.message || '服务端回答失败');
      error.code = value.code;
      throw error;
    }
    onEvent(value);
    return value.type === 'done';
  });
}

class ServerAnswers {
  constructor(fetchService = fetch) {
    this.fetchService = fetchService;
  }

  async answer(provider, payload, question, onEvent, signal, ids = {}, version = null) {
    if (!provider.interviewId) throw new Error('请先开始面试');
    signal.throwIfAborted();
    const headers = {
      ...serviceHeaders(provider), 'Content-Type': 'application/json', 'X-InterviewMate-Knowledge-Status': '1',
    };
    const send = (route, body) => this.fetchService(provider.baseUrl + route, {
      method: 'POST', signal, headers, body: JSON.stringify(body),
    });
    const deliver = event => {
      if (ids.question_id && event.question_id !== ids.question_id) throw new Error('回答的题目编号不匹配');
      onEvent(event);
    };
    const { systemPrompt, styleName } = payload;
    const response = await checked(await send('/answers/stream', {
      question, ...ids, settings: { systemPrompt, styleName },
      ...(version ? { knowledge_mode: 'server', knowledge_version: version } : {}),
    }));
    return readEvents(response, deliver);
  }
}

module.exports = { ServerAnswers, readEvents, readSseData };
