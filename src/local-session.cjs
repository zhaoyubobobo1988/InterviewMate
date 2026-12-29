const { randomUUID } = require('node:crypto');
const { LOCAL_PROFILE } = require('./interview-records.cjs');
const { buildSearch, excerptForQuestion, lookupTerms } = require('./material-search.cjs');

// ASR punctuation is optional. Accept requests like “介绍一下你自己” as well as questions.
function isInterviewQuestion(text) {
  const sentences = text.match(/[^。！？!?\n]+[。！？!?]*/gu) || [];
  return sentences.some(sentence => {
    const line = sentence.trim();
    const words = line.replace(/[\s，,。.!！?？、]/gu, '');
    if (!words || /^(嗯|对|好|好的|行|可以|明白了?|了解了?|知道了?|收到|谢谢|是的|没问题|不错|非常好)+$/u.test(words)) return false;
    // Don't treat a lead-in, a sound check or the interviewer's own presentation as a question.
    const request = words.replace(/^(?:嗯|喂|好的?|那|我这边|请问?|你|您|现在|这边|麻烦|可以|能不能|能否?|是否)+/u, '');
    if (/^(?:稍等|稍微等|等一下|等一会|稍候)/u.test(request) && !/[，,]/u.test(line)) return false;
    if (/^(?:听得?(?:到|见|清楚?)|看得?(?:到|见|清楚?))(?:我|的|声音|说话|讲话|屏幕|画面|共享|了|吗|么|吧|啊)*$/u.test(request)) return false;
    if (/^(?:can|could) you (?:hear|see) (?:me|my screen)(?: clearly| now)?[?？. ]*$/i.test(line)) return false;
    if (/^(?:在吗|开始了?吗|准备好了?吗|了?吗|声音(?:正常|清楚|可以)吗|没问题了?吧|明白了吗|还有人在吗)$/u.test(request)) return false;
    if (/^(?:把|将)?(?:你的)?(?:摄像头|麦克风|屏幕|声音|视频)(?:开|关|调|共享|打开|关闭|切换|有点|太|能听到|能看见|清楚|正常)(?:大|小|一点|一下|了|吗|吧|可以吗|好吗)*$/u.test(request)) return false;
    if (/^(?:先|把)*(?:共享|打开|关闭|关掉|开|关)(?:一下|下|你的|您的|个)?(?:屏幕|麦克风|摄像头|视频)(?:吗|吧|可以吗|好吗|一下|就行)*$/u.test(request)) return false;
    if (/^(?:好的?|那|嗯)*(?:接下来|下面|我们|咱们|今天)+(?:先|再|就)*(?:聊一?聊|聊一下|说一?说|讲一?讲|来聊|谈一?谈)(?:你的)?(?:项目|项目经历|流程|工作经历|技术|基础知识|下一题)$/u.test(words)) return false;
    if (/^(?:我|我们|咱们)(?:刚才|之前|已经|刚刚|也)*(?:说过|提到过|聊过|问过|了解了)(?:你|您|这个|有关).+(?:了|的问题|的情况)$/u.test(words) && !/[?？]/u.test(line)) return false;
    if (/^(?:ok(?:ay)?[, ]*|hi[, ]*)?(?:are you (?:there|ready)|can we (?:start|begin)|(?:can|could|would) you (?:please )?(?:share your screen|turn on your camera))\b/i.test(line)) return false;
    if (/^(?:那|我|我们|这边|还|再|想|先|来|就|有)*(?:问一下|问个问题|问一个问题|下一个问题|还有一个问题|了解一下)$/u.test(words)) return false;
    if (/^(?:嗯|好|那|接下来|下面)*(?:我|我们)(?:这边|先|再|简单|给你|给大家|来|会)*(?:介绍|讲|说|解释|分享|演示)/u.test(words) && !/[?？]/u.test(line)) return false;
    if (/[?？]/u.test(line)) return true;
    if (/(?:为什么|为啥|为何|怎么|怎样|如何|什么|哪(?!怕)|多少|多长|多久|几次|是否|能否|可否|有没有|能不能|可不可以|会不会|是不是|要不要|对不对|有何|啥)/u.test(words)) return true;
    if (/(?:吗|么|呢|对吧|是吧|行不行)$/u.test(words)) return true;
    if (/(?:几[个台种年人条层步倍天家项]|多[大高快远]|有没用过|用没用过|展开讲|说下|讲下|解释下|举例说明|给(?:我|我们)举|来个例子)/u.test(words) &&
        /^(?:你|您|那|这|能|请|再|具体|大概|简单|麻烦|一共|总共|当时|项目|分别|给|说|讲|举|解释|展开)/u.test(words)) return true;
    if (/^(?:请|麻烦|再|你|您|简单|具体|详细)*(?:讲述|举例|举个|阐述|对比|概括|分析下|设计下|介绍下|演示一下|复盘一下|补充一下|展开一点|说来听听)/u.test(words)) return true;
    if (/^(?:那)?(?:你|您).{1,36}还是.{1,36}$/u.test(words)) return true;
    if (/(?:自我介绍|项目介绍|介绍一下|介绍下|说说|说一下|说一说|讲讲|讲一讲|讲一下|聊聊|谈谈|谈一下|举一?个例子|展开说|详细说|解释一下|描述一下|分析一下|比较一下|设计一下|写一下|手写|请只?回答|我想了解)/u.test(words)) return true;
    if (/(?:请|麻烦|能否|你来|你能|你先)(?:你|您|再|简单|具体|详细|直接|来)*(?:介绍|讲|谈|说|聊|举|解释|描述|分析|比较|设计|写|回答|给出|列举|总结|评价|实现)/u.test(words)) return true;
    return /^(?:please\s+)?(?:what|why|when|where|which|who|how|(?:can|could|would|did|do|are|have|were|will|should)\s+you|tell (?:me|us)|explain|describe|walk (?:me|us) through|give (?:me|us)|introduce yourself|compare|design|outline|implement)\b/i.test(line);
  });
}

// Keep both ends: long spoken questions often put the actual request at the end.
function excerpt(text, limit) {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return chars.slice(0, half).join('') + '…' + chars.slice(half + 1 - limit).join('');
}

// Look up earlier turns locally. The actual speech stays separate from suggested AI answers.
function recall(blocks, question) {
  if (!blocks.length) return [];
  if (/第一(?:题|个问题)|最开始|最早提到|刚开场|一开始/u.test(question)) return blocks.slice(0, 2);
  const query = lookupTerms(question).replace(/前面|之前|那个|关于|提到|说的|说过|再谈|还记得|当时|实际|刚刚|刚才/gu, ' ');
  return buildSearch(blocks)(query, 2, 0.5).sort((a, b) => a.order - b.order);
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
    let cursor = end;
    while (cursor > 0 && remaining > 0) {
      const { speaker, text } = this.dialogue[--cursor];
      const chars = Array.from(text);
      context.push({ speaker, text: chars.length > remaining ? chars.slice(-remaining).join('') : text });
      remaining -= chars.length;
    }
    const recent = context.reverse();
    if (cursor === 0 && remaining >= 0) return recent;
    const older = this.dialogue.slice(0, cursor);
    if (remaining < 0) {
      const item = this.dialogue[cursor];
      older.push({ ...item, text: Array.from(item.text).slice(0, -remaining).join('') });
    }
    const blocks = [];
    for (const { speaker, text } of older) {
      const last = blocks.at(-1);
      if (speaker === 'candidate' && last?.speaker === 'interviewer') {
        last.heading = last.text;
        last.text = text;
        last.speaker = speaker;
      } else blocks.push({ order: blocks.length, speaker, text });
    }
    const question = this.dialogue[end].text;
    const recalled = [];
    for (const { speaker, heading, text } of recall(blocks, question)) {
      if (heading) recalled.push({ speaker: 'interviewer', text: excerpt(heading, 100), recalled: true });
      recalled.push({ speaker, text: text.length <= 400 ? text : excerptForQuestion(text, question), recalled: true });
    }
    return recalled.concat(recent);
  }

  beginTurn(conversationId, id, question) {
    if (conversationId === undefined) return;
    if (conversationId !== this.conversationId) throw new Error('对话上下文已变更，请重新提问');
    // Keep the previous eight turns and retrieve at most two earlier questions. Never recall old AI answers.
    const previous = this.turns.filter(turn => turn.id !== id);
    const turns = previous.slice(-8);
    const older = previous.slice(0, -8).map((turn, order) => ({ text: turn.question, order }));
    const history = recall(older, question).map(({ text }) => ({ question: text, recalled: true }));
    history.push(...turns.map((turn, i) => ({
      question: i < turns.length - 2 ? excerpt(turn.question, 66) : turn.question,
      answer: i === turns.length - 1 ? turn.answer : undefined,
    })));
    const current = { id, question: excerpt(question, 250) };
    this.turns = [...previous, current];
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
