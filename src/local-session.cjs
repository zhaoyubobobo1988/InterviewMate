const { randomUUID } = require('node:crypto');
const { LOCAL_PROFILE } = require('./interview-records.cjs');

// ASR punctuation is optional. Accept requests like “介绍一下你自己” as well as questions.
function isInterviewQuestion(text) {
  const sentences = text.match(/[^。！？!?\n]+[。！？!?]*/gu) || [];
  return sentences.some(sentence => {
    const line = sentence.trim();
    const words = line.replace(/[\s，,。.!！?？、]/gu, '');
    if (!words || /^(嗯|对|好|好的|行|可以|明白了?|了解了?|知道了?|收到|谢谢|是的|没问题|不错|非常好)+$/u.test(words)) return false;
    // Don't treat a lead-in, a sound check or the interviewer's own presentation as a question.
    const request = words.replace(/^(?:嗯|喂|好的?|那|我这边|请|你|您|现在|这边|麻烦|可以|能不能|能)+/u, '');
    if (/^(?:稍等|稍微等|等一下|等一会|稍候|打开摄像头|开一下摄像头|共享屏幕)/u.test(request) && !/[，,]/u.test(line)) return false;
    if (/^(?:听得?(?:到|见|清楚?)|看得?(?:到|见|清楚?))(?:我|的|声音|说话|讲话|屏幕|画面|共享|了|吗|么|吧|啊)*$/u.test(request)) return false;
    if (/^(?:can|could) you (?:hear|see) (?:me|my screen)\b/i.test(line)) return false;
    if (/^(?:那|我|我们|这边|还|再|想|先|来|就|有)*(?:问一下|问个问题|问一个问题|下一个问题|还有一个问题|了解一下)$/u.test(words)) return false;
    if (/^(?:嗯|好|那|接下来|下面)*(?:我|我们)(?:这边|先|再|简单|给你|给大家|来|会)*(?:介绍|讲|说|解释|分享|演示)/u.test(words) && !/[?？]/u.test(line)) return false;
    if (/[?？]/u.test(line)) return true;
    if (/(?:为什么|为啥|为何|怎么|怎样|如何|什么|哪(?!怕)|多少|多长|多久|几次|是否|能否|可否|有没有|能不能|可不可以|会不会|是不是|要不要|对不对|有何|啥)/u.test(words)) return true;
    if (/(?:吗|么|呢|对吧|是吧|行不行)$/u.test(words)) return true;
    if (/(?:自我介绍|项目介绍|介绍一下|介绍下|说说|说一下|说一说|讲讲|讲一讲|讲一下|聊聊|谈谈|谈一下|举一?个例子|展开说|详细说|解释一下|描述一下|分析一下|比较一下|设计一下|写一下|手写|请只?回答|我想了解)/u.test(words)) return true;
    if (/(?:请|麻烦|能否|你来|你能|你先)(?:你|您|再|简单|具体|详细|直接|来)*(?:介绍|讲|谈|说|聊|举|解释|描述|分析|比较|设计|写|回答|给出|列举|总结|评价|实现)/u.test(words)) return true;
    return /^(?:please\s+)?(?:what|why|when|where|which|who|how|(?:can|could|would|did|do|are|have)\s+you|tell me|explain|describe|walk me through|give me|introduce yourself)\b/i.test(line);
  });
}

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
      last.text += '\n' + text.trim();
    } else {
      this.dialogue.push({ id, speaker, text: text.trim() });
    }
    return true;
  }

  dialogueBefore(conversationId, id) {
    if (!conversationId) return [];
    if (conversationId !== this.conversationId) throw new Error('对话上下文已变更，请重新提问');
    // A manual question can be selected after newer speech has already arrived.
    const end = this.dialogue.findIndex(entry => entry.id === id);
    if (end <= 0) return [];
    // Keep the complete local timeline. Bound only the text sent with this question.
    const context = [];
    let remaining = 4000;
    for (let i = end - 1; i >= 0 && remaining > 0; i--) {
      const { speaker, text } = this.dialogue[i];
      const chars = Array.from(text);
      context.push({ speaker, text: chars.length > remaining ? chars.slice(-remaining).join('') : text });
      remaining -= chars.length;
    }
    return context.reverse();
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

module.exports = { LocalSession, isInterviewQuestion };
