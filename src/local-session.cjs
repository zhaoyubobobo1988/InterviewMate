const { randomUUID } = require('node:crypto');
const { LOCAL_PROFILE } = require('./interview-records.cjs');
const { buildSearch, excerptForQuestion, lookupTerms, needsTopic, recentTopic } = require('./material-search.cjs');

// A pause can end an ASR segment in the middle of a question. Never send a
// fragment on a timer: the interviewer may still be adding constraints.
function interviewIntent(text) {
  const speech = text.trim();
  const tail = speech.split(/[，,。！？!?；;\n]/u).filter(Boolean).at(-1)?.trim() || '';
  if (/(?:[，,、：:]|…+|\.{3,})$/u.test(speech) ||
      /(?:还没(?:说|讲|问)完|别急着?(?:回?答|说)|等我(?:说|讲|问)完|我(?:先|再)?补充(?:一?个|一下)?(?:条件|背景|前提))$/u.test(tail) ||
      /^(?:我想问的是|我的问题是|我的意思是|就是(?:说)?|比如说|例如|如果|假设|假如|当你)$/u.test(tail) ||
      (/(?:提到的[那这]个|这类)$/u.test(tail) && !/[？?]$/u.test(speech))) return 'wait';

  let asked = false;
  for (const sentence of speech.match(/[^。！？!?\n]+[。！？!?]*/gu) || []) {
    const line = sentence.trim().replace(/^(?:嗯+|好的?|对)[，,\s]+/u, '');
    const clauses = line.split(/[，,；;]/u).map(part => part.replace(/\s/gu, ''));
    const first = clauses[0], last = clauses.at(-1);
    // A cancellation or the interviewer's own answer can withdraw a question.
    // Never veto a new request just because the introduction was a remark.
    if (withdrawn(last)) { asked = false; continue; }
    // “因为…” may also explain why the interviewer is asking. It only
    // cancels an earlier question when it starts a new sentence.
    const selfAnswer = /^(?:其实|这个问题)?(?:后来(?:我们)?发现|原因是|答案是|因为|主要是(?:因为|为了))/u.test(first);
    const closed = selfAnswer || withdrawn(first);
    if (closed) asked = false;
    if (closed || narration(first)) {
      // Prefer an explicit request, even with a trailing format instruction.
      const rest = clauses.slice(1);
      const target = rest.find(part => /^(?:那|所以|现在)*(?:请|麻烦|你|您|能否|能不能)/u.test(part)) || last;
      if (rest.length && !narration(target) && requestsAnswer(target)) asked = true;
    } else if (clauses.length > 1 && soundCheck(last)) {
      // A trailing "你还听得到吗" doesn't turn a connection problem into a question.
      if (requestsAnswer(clauses.slice(0, -1).join('，'))) asked = true;
    } else if (requestsAnswer(line, clauses.length > 1 ? first : '')) asked = true;
  }
  if (asked) return 'answer';
  if (/^(?:那|先|我们|现在)*(?:如果|假如|假设|假定|比如|比方说|考虑这样一个场景)/u.test(speech)) return 'wait';
  return 'ignore';
}

function isInterviewQuestion(text) {
  return interviewIntent(text) === 'answer';
}

const moreDetail = /^往(?:深|细)了?[说讲谈](?:一?点儿?|一?些|一?下)?(?:吧)?$/u;

function followUpContext(text, recent) {
  // Look past one acknowledgement, never past an intervening topic change.
  let last = recent.at(-1);
  if (last?.speaker === 'interviewer' && acknowledgement(last.text.replace(/^\p{Script=Han}[，,]\s*/u, ''))) last = recent.at(-2);
  const reply = last?.speaker === 'candidate' && last.text.split(/[，,。！？!?\n]/u)
    .some(part => !acknowledgement(part) && !soundCheck(part)) ? last : undefined;
  const cue = text.replace(/^(?:嗯|好的?|那|[，,\s])+/u, '').replace(/[。？?!！]+$/u, '');
  const implicit = /^(?:然后|再?后来|还有|接下来|结果|比如|(?:继续|接着)(?:往下)?[说讲]?|往下[说讲]|展开|再细一点|(?:具体|实际)(?:数字|数据|指标))(?:呢|吧|啊)?$/u.test(cue);
  // ASR can mishear the initial “再”. Only trust the remainder after an
  // actual reply, never for a negative or first-person statement.
  const clipped = !/^[我不别没]/u.test(cue) && moreDetail.test(cue.slice(1));
  return { cue, reply, implicit, clipped };
}

function followUpTarget(question, dialogue) {
  const { cue, reply, implicit, clipped } = followUpContext(question, dialogue);
  if (implicit || clipped || moreDetail.test(cue) || /^(?:再|请|这个)*(?:具体一点|详细一点|展开一下)$/u.test(cue)) return reply;
}

// Re-evaluate the whole question: the final fragment may only contain the
// object of an earlier request, e.g. “能不能把刚才的……” + “流程画出来”。
function interviewerSegment(text, prefix, recent = []) {
  const current = text.trim();
  const newTopic = /^(?:换个|换一[个道]|下一[个道]|另外一[个道])(?:问题|话题|题)/u.test(current);
  const joined = prefix && !newTopic && !current.startsWith(prefix);
  const question = joined ? prefix + '\n' + current : current;
  let intent = interviewIntent(question);
  if (!joined && intent !== 'wait') {
    const { cue, reply, implicit, clipped } = followUpContext(current, recent);
    if (implicit || (clipped && intent === 'ignore')) {
      intent = reply ? 'answer' : 'ignore';
    } else if (intent === 'ignore' && reply && /[？?]$/u.test(reply.text) && !acknowledgement(current)) {
      // “您想听缓存还是数据库？” → “数据库。” Only accept a choice from that clarification.
      const choice = cue.replace(/^(?:就|先|说|讲|谈|聊)+/u, '').replace(/(?:这部分|这块|吧)$/u, '');
      const clarification = reply.text.split(/[。！？!?\n]/u).at(-2).replace(/[，,\s]/gu, '');
      const [left, right] = clarification.split('还是');
      if (choice.length >= 2 && left && right && (left.endsWith(choice) || right.startsWith(choice))) intent = 'answer';
    }
  }
  return { ...(joined && { combined: question }), isQuestion: intent === 'answer', unfinished: intent === 'wait' };
}

function withdrawn(clause) {
  return /^(?:算了|那|这题|这个问题|我们|直接)*(?:(?:不用|不需要|无需|先别)(?:再)?(?:回?答|讲|说|解释)|跳过|先放一边)/u.test(clause) ||
    /^(?:其实|这个问题)?我(?:来|先|可以)(?:告诉|解释|回答)/u.test(clause) ||
    /^我(?:已经|大致|大概|基本)?(?:明白|清楚|了解|理解)了[。！]?$/u.test(clause) ||
    /(?:(?:已经|刚才)(?:[讲说答]过|解释过)了|(?:后来|现在)想明白了|(?:后|回头)再(?:定|说|讨论))[。！]?$/u.test(clause);
}

function narration(clause) {
  const first = clause.replace(/^(?:嗯|好的?|其实|最后|下一步|接下来|下面)+/u, '');
  if (/[?？]/u.test(first) && /[你您]/u.test(first)) return false;
  if (/^(?:那|刚才|之前|当时|后来|等|让|先|我们|我|也|在|还)*(?:(?:跟|和|与|向).{1,12})?(?:想过|在想|问过|讨论过|聊过|提到过|讨论的是|想想|想一下)/u.test(first)) return true;
  if (/^我(?:应该|该|还要)问(?:点|些)?什么/u.test(first)) return true;
  if (/[?？]/u.test(first)) return false;
  return /^(?:那|这里)*(?:我们?|之后|稍后)(?:这边|先|再|简单|详细|给你|给大家|来|会)*(?:介绍|自我介绍|讲|说|解释|分享|演示|聊|谈|从|把)/u.test(first) ||
    /^(?:这就是我们|我们?(?:也)?不(?:知道|清楚)|你刚(?:刚|才)说的.+我(?:明白|理解)了)/u.test(first) ||
    /^(?:我们?|咱们)(?:其实|只是|主要|通常|一般)*(?:在想|知道|清楚|理解|会看|问(?:过)?(?:其他|别人|同事)|(?:更|最|比较)?(?:看重|看中|关注|在意|考察)的是)/u.test(first);
}

function acknowledgement(line) {
  const words = line.replace(/[\s，,。.!！?？、]/gu, '');
  return !words || /^(?:嗯|哦|对|好|好的|行|可以|明白了?|了解了?|知道了?|收到|谢谢|是的|没问题|不错|非常好|你好|您好|ok)+$/iu.test(words);
}

function soundCheck(line) {
  return /^(?:你好|喂|你|您|我|[那这][边里]|现在|还|能不能|能否?|是否|可以|请问|方便|\s)*(?:(?:听不)?听得?(?:到|见|清楚?)|(?:看不)?看得?(?:到|见|清楚?))(?:我|的|声音|说话|讲话|屏幕|画面|共享|了|吗|嘛|么|吧|啊|[?？。！.!\s])*$/u.test(line) ||
    /^(?:can|could) you (?:hear|see) (?:me|my screen)(?: clearly)?(?: now)?[?？. ]*$/i.test(line);
}

// ASR punctuation is optional. Accept requests like “介绍一下你自己” as well as questions.
function requestsAnswer(line, lead) {
  const words = line.replace(/[\s，,。.!！?？、]/gu, '');
  if (acknowledgement(line) || soundCheck(line)) return false;
  // Don't treat a lead-in, a sound check or the interviewer's own presentation as a question.
  const request = words.replace(/^(?:嗯|喂|好的?|那边|那|我这边|请问?|你好|你|您|现在|这边|帮我|麻烦|可以|能不能|能否?|是否|方便|先)+/u, '');
  if (/^(?:稍等|稍微等|等一下|等一会|稍候)/u.test(request) && !/[，,]/u.test(line)) return false;
  if (/^(?:在吗|开始了?吗|准备好了?吗|了?吗|声音(?:正常|清楚|清晰|可以)吗|没问题了?吧|明白了吗|还有人在吗)$/u.test(request)) return false;
  if (/^(?:把|将)?(?:你的)?(?:摄像头|麦克风|屏幕|声音|视频)(?:现在)?(?:开|关|调|共享|打开|关闭|切换|有点|太|能听到|能看见|清楚|正常)(?:大|小|一点|一下|了|吗|吧|可以吗|好吗)*$/u.test(request)) return false;
  if (/^(?:先|把)*(?:共享|打开|关闭|关掉|开|关)(?:一下|下|个)?(?:你的|您的)?(?:屏幕|麦克风|摄像头|视频)(?:吗|吧|可以吗|好吗|一下|就行)*$/u.test(request)) return false;
  if (/^(?:好的?|那|嗯)*(?:接下来|下面|我们|咱们|今天)+(?:先|再|就)*(?:聊一?聊|聊一下|说一?说|讲一?讲|来聊|谈一?谈)(?:你的)?(?:项目|项目经历|流程|工作经历|技术|基础知识|下一题)$/u.test(words)) return false;
  if (/^(?:ok(?:ay)?[, ]*|hi[, ]*)?(?:are you (?:there|ready)|can we (?:start|begin)|(?:can|could|would) you (?:please )?(?:share your screen|turn on your camera))\b/i.test(line)) return false;
  if (/^(?:那|我|我们|这边|还|再|想|先|来|就|有)*(?:问一下|问个问题|问一个问题|下一个问题|还有一个问题|了解一下)$/u.test(words)) return false;
  if (/[?？]/u.test(line)) return true;
  if (/(?:为什么|为啥|为何|怎么|怎样|如何|什么|哪(?!怕)|多少|多长|多久|几次|是否|能否|可否|有没有|能不能|可不可以|会不会|是不是|要不要|对不对|有何|啥)/u.test(words)) return true;
  if (/(?:吗|么|呢|对吧|是吧|行不行)$/u.test(words)) return true;
  if (shortRequest(words) || (lead && shortRequest(lead))) return true;
  if (/(?:几[个台种年人条层步倍天家项]|多[大高快远]|有没用过|用没用过|展开讲|说下|讲下|解释下|举例说明|给(?:我|我们)举|来个例子)/u.test(words) &&
      /^(?:你|您|那|这|能|请|再|具体|大概|简单|麻烦|一共|总共|当时|项目|分别|给|说|讲|举|解释|展开)/u.test(words)) return true;
  if (/^(?:请|麻烦|再|你|您|简单|具体|详细)*(?:讲述|举例|举个|阐述|对比|概括|分析下|设计下|介绍下|演示一下|复盘一下|补充一下|展开一点|说来听听)/u.test(words)) return true;
  if (/^(?:那|这是|那是)?(?:你|您).{1,36}还是.{1,36}$/u.test(words)) return true;
  if (/^(?:那|请|再|你|您|来|麻烦|现场|帮我|直接)*(?:手写|演示一下|(?:写|给出?)一[个段份])/u.test(words)) return true;
  if (/(?:自我介绍|项目介绍|介绍一下|介绍下|说说|说一下|说一说|讲讲|讲一讲|讲一下|聊聊|谈谈|谈一下|举一?个例子|展开说|详细说|解释一下|描述一下|分析一下|比较一下|设计一下|写一下|请只?回答|我想了解)/u.test(words)) return true;
  if (/(?:请|麻烦|能否|你来|你能|你先)(?:你|您|再|简单|具体|详细|直接|来)*(?:用.{1,10})?(?:介绍|讲|谈|说|聊|举|解释|描述|分析|比较|设计|写|回答|给出|列举|概括|总结|评价|实现)/u.test(words)) return true;
  return /^(?:please\s+)?(?:what|why|when|where|which|who|how|(?:can|could|would|did|do|are|have|were|will|should)\s+you|tell (?:me|us)|explain|describe|walk (?:me|us) through|give (?:me|us)|introduce yourself|compare|design|outline|implement)\b/i.test(line);
}

// Short imperatives without a question word.
function shortRequest(words) {
  const command = words.replace(/^(?:那|好|请|麻烦|你|您|先|再|也|就)+/u, '');
  if (moreDetail.test(command)) return true;
  if (/^(?:这个|这点|这部分|这一块|这里|这方面|这一步|能|再|说得|讲得|讲|说|稍微|更)*(?:具体|详细|深入|清楚)(?:一?点儿?|一?些)(?:吧|好吗)?$/u.test(command)) return true;
  if (/^(?:把.{1,40}|这(?:个|点|部分|一块|里|方面|一步))?(?:也|再|具体|详细)*(?:展开|补充|细讲|细说|解释|说明|对比|比较)(?:一?下|一点|些)(?:吧)?$/u.test(command)) return true;
  if (/^(?:带|给|帮)(?:我|我们|大家)(?:过|走|捋|梳理|演示|讲|说)一(?:遍|下|个)/u.test(command)) return true;
  if (/^(?:把|将).+(?:过|走|演示|捋)一遍(?:吧)?$/u.test(command) || /[你您](?:再)?(?:说|讲|解释)一遍/u.test(command)) return true;
  if (/^(?:挑|选|找).+(?:讲|说|谈|分析|介绍)(?:一?下|讲|说|谈|吧)?$/u.test(command) ||
      /^从.+(?:开始吧|(?:开始[讲说谈]|说起|讲起|谈起)吧?)$/u.test(command)) return true;
  return false;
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

  dialogueBefore(conversationId, id, currentQuestion) {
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
    let question = currentQuestion ?? this.dialogue[end].text;
    if (currentQuestion && needsTopic(question)) question += '\n' + recentTopic(recent);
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

module.exports = { LocalSession, isInterviewQuestion, interviewIntent, interviewerSegment, followUpTarget };
