const { randomUUID } = require('node:crypto');
const { LOCAL_PROFILE } = require('./interview-records.cjs');

// Keep both ends: long spoken questions often put the actual request at the end.
function excerpt(text, limit) {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return chars.slice(0, half).join('') + '…' + chars.slice(half + 1 - limit).join('');
}

class LocalSession {
  constructor(records) {
    this.records = records;
    this.speakers = new Map();
    this.clearTurns();
  }

  state() { return { local: true, interview: this.interview }; }

  async start() {
    if (this.interview) return this.state();
    const interview = { interview_session_id: randomUUID(), started_at: new Date().toISOString() };
    this.interview = interview;
    try { await this.records.begin(LOCAL_PROFILE, interview); }
    catch (error) { this.interview = undefined; throw error; }
    return this.state();
  }

  requireInterview() {
    if (!this.interview) throw new Error('请先开始本机面试');
    return this.interview.interview_session_id;
  }

  resetConversation(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('连续对话开关无效');
    this.conversationId = enabled ? randomUUID() : undefined;
    this.clearTurns();
    return this.conversationId;
  }

  clearTurns() {
    this.turns = [];
    this.dialogue = [];
  }

  recordSpeech(id, speaker, text, conversationId) {
    this.speakers.set(id, speaker);
    if (!conversationId || conversationId !== this.conversationId || !text.trim()) return false;
    // Pauses can split one spoken answer into several ASR results.
    const last = this.dialogue.at(-1);
    if (speaker === 'candidate' && last?.speaker === speaker) {
      last.text = excerpt(last.text + '\n' + text.trim(), 600);
    } else {
      this.dialogue.push({ id, speaker, text: excerpt(text.trim(), speaker === 'candidate' ? 600 : 250) });
      if (this.dialogue.length > 9) this.dialogue.shift();
    }
    return true;
  }

  dialogueBefore(conversationId, id) {
    if (!conversationId) return [];
    if (conversationId !== this.conversationId) throw new Error('对话上下文已变更，请重新提问');
    // A manual question can be selected after newer speech has already arrived.
    const end = this.dialogue.findIndex(entry => entry.id === id);
    if (end <= 0) return [];
    return this.dialogue.slice(0, end).map(({ speaker, text }, i) => ({
      speaker, text: i < end - 2 ? excerpt(text, 66) : text,
    }));
  }

  beginTurn(conversationId, id, question) {
    if (conversationId === undefined) return;
    if (conversationId !== this.conversationId) throw new Error('对话上下文已变更，请重新提问');
    // At most 6 short excerpts, 2 recent questions and 1 reference answer (1,496 characters).
    const turns = this.turns.filter(turn => turn.id !== id);
    const history = turns.map((turn, i) => ({
      question: i < turns.length - 2 ? excerpt(turn.question, 66) : turn.question,
      answer: i === turns.length - 1 ? turn.answer : undefined,
    }));
    const current = { id, question: excerpt(question, 250) };
    this.turns = [...turns.slice(-7), current];
    return {
      history,
      finish: answer => {
        if (answer) current.answer = excerpt(answer, 600);
        else this.turns = this.turns.filter(turn => turn !== current);
      },
    };
  }

  async end() {
    const interview = this.interview;
    if (!interview) return this.state();
    const now = Date.now();
    await this.records.finish(LOCAL_PROFILE, {
      interview_session_id: interview.interview_session_id,
      ended_at: new Date(now).toISOString(),
      elapsed_seconds: Math.max(0, Math.floor((now - Date.parse(interview.started_at)) / 1000)),
    });
    this.interview = undefined;
    this.speakers.clear();
    this.resetConversation(false);
    return this.state();
  }
}

module.exports = { LocalSession };
