// Chinese character bigrams plus alphanumeric tokens, ranked with BM25.
function tokens(text) {
  const words = text.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9_]+/gu) ?? [];
  return words.flatMap(word => /^[a-z0-9_]+$/.test(word) ? [word] :
    Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)));
}

function buildSearch(blocks) {
  const frequency = new Map();
  let length = 0;
  const documents = blocks.map(block => {
    const words = tokens((block.heading || '') + ' ' + block.text);
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const word of counts.keys()) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    length += words.length;
    return { block, counts, size: words.length };
  });
  const average = length / documents.length;
  return (query, limit = 4, relativeCutoff = 0) => {
    const terms = new Set(tokens(query));
    const ranked = [];
    for (const { block, counts, size } of documents) {
      let score = 0;
      for (const term of terms) {
        const n = counts.get(term);
        if (!n) continue;
        const df = frequency.get(term);
        const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5));
        score += idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * size / average));
      }
      if (score > 0) ranked.push({ block, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, limit).filter(item => item.score >= ranked[0].score * relativeCutoff).map(item => item.block);
  };
}

function documentBlocks(documents) {
  const blocks = [];
  for (const { name, text } of documents) {
    let section = 0;
    const headings = [];
    for (const part of text.split(/^(?=#{1,6}[ \t]+)/m)) {
      const body = part.trim();
      if (!body) continue;
      const title = /^(#{1,6})[ \t]+([^\r\n]+)/u.exec(body);
      if (title) {
        headings.length = title[1].length - 1;
        headings.push(title[2].trim());
        // A parent heading such as “项目摘要” is searchable through its children.
        if (title[0] === body && body !== text.trim()) continue;
      }
      section++;
      const heading = headings.filter(Boolean).join(' / ').slice(-100) || '第 ' + section + ' 段';
      // A little overlap keeps a paragraph crossing a long section boundary searchable.
      for (let i = 0; i < body.length; i += 940) {
        const text = body.slice(i, i + 1080);
        if (text.trim()) blocks.push({ name, heading, text });
        if (i + 1080 >= body.length) break;
      }
    }
  }
  return blocks;
}

function lookupTerms(question) {
  return question.replace(/(?:请只说|请问|请你|我们|你们|刚才|这个|你的|怎么|如何|一下|为什么|多少|哪些|什么|举例|是不是|具体|提供|介绍|说说|可以|能否|回答|问题|提到了?|说的|你会|那种|那个|几个|一共|两个数字)/gu, ' ');
}

function excerptForQuestion(text, query) {
  const terms = new Set(tokens(lookupTerms(query)));
  const quantitative = /多少|几个|时间|[pP]\s*\d+|多久|百分|哪[几两]|多长|数量|数字/.test(query);
  const units = new Set([...query.matchAll(/(?:多少|几)\s*(个|秒|毫秒|场|家|人|次|台|年|天|月|小时|分钟|万|亿|倍|%)/gu)].map(match => match[1]));
  const asksCode = /变量|字段|参数|错误码|函数|接口名|关键字|报错/u.test(query);
  // Keep values with their units and table cells with the rest of their row.
  const chunks = [];
  for (const part of text.split(/(?<=[。！？])(?!\s*\|)|\n(?=#{1,6}\s|[^\n]*\|)/u)) {
    if (!part.trim()) continue;
    for (let offset = 0; offset < part.length; offset += 130) {
      const snippet = part.slice(offset, offset + 200).trim();
      const words = new Set(tokens(snippet));
      let score = 0;
      for (const term of terms) {
        if (words.has(term)) score += /^p\d+$/u.test(term) ? 14 : term.length;
      }
      if (quantitative) {
        const numbers = snippet.match(/\d+(?:[,.]\d+)?/g) || [];
        score += Math.min(6, numbers.length * 1.2);
        for (const unit of units) {
          const values = snippet.match(new RegExp('\\d\\s*' + unit, 'gu'));
          if (values) score += 5 * Math.min(3, values.length);
        }
      }
      if (/[a-z]+_[a-z_]+/.test(snippet)) score += asksCode ? 13 : 2;
      if (/^#{1,6}\s/.test(snippet)) score *= 0.35;
      chunks.push({ snippet, score });
      if (offset + 200 >= part.length) break;
    }
  }
  const best = chunks.reduce((a, b) => a.score >= b.score ? a : b);
  const i = chunks.indexOf(best);
  const preceding = chunks[i - 1];
  if (preceding?.snippet.includes('|') && best.snippet.includes('|') && !/\d/.test(preceding.snippet) &&
      preceding.snippet.length + best.snippet.length <= 200) return preceding.snippet + '\n' + best.snippet;
  return best.snippet;
}

// Follow references back through short follow-ups, stopping at the latest named topic.
function needsTopic(text) {
  const q = text.trim();
  if (/^(?:回到|换个|换一|另外|再聊|再谈|说回|重新说)/u.test(q)) return false;
  return /^(?:那[，,\s]*)?(?:如果它|假如它|它|这个|这种|上述|刚才那个|再?往[深细]|继续|展开|然后呢|再?具体|详细一点|再举个例子)/u.test(q) ||
    (/^那/u.test(q) && tokens(lookupTerms(q)).length < 6);
}

function recentTopic(dialogue) {
  const recent = dialogue.slice(-6).filter(entry => !entry.recalled && !/^(?:嗯|好的?|明白了?|了解了?)[，,。！\s]*$/u.test(entry.text));
  const anchor = recent.findLast(entry => entry.speaker === 'interviewer' && !needsTopic(entry.text));
  const reply = recent.findLast(entry => entry.speaker === 'candidate');
  // A new interviewer question without a reply supersedes the previous answer.
  const parts = anchor ? [anchor] : [];
  if (reply && recent.indexOf(reply) > recent.indexOf(anchor)) parts.push(reply);
  return parts.map(entry => entry.text.slice(-120)).join('\n');
}

function indexMaterials(documents) {
  const find = buildSearch(documentBlocks(documents));
  return (question, previous = '', original = question) => {
    let terms = lookupTerms(question);
    if (/自我介绍|介绍一下你自己|介绍下自己/u.test(question)) terms += ' 个人画像 个人简介 自我介绍';
    const projectIntro = /(?:介绍|说说|聊聊|讲讲|谈谈|描述).{0,12}项目|项目(?:经历|介绍)/u.test(original);
    if (projectIntro) terms += ' 项目摘要 项目经历 本人职责 我负责';
    const query = previous && needsTopic(question) ? terms + ' ' + lookupTerms(previous.slice(-240)) : terms;
    const keys = new Set(tokens(query));
    if (!keys.size) return [];
    const metrics = original.match(/\bP\d{2,3}\b/gi);
    return find(query, 4, 0.3)
      .filter(block => {
        if (projectIntro && /不列为个人项目|(?:本人|候选人|我)(?:未|没有)参与(?:该项目|此项目|[，。；\s]|$)/u.test(block.text)) return false;
        const words = new Set(tokens(block.heading + ' ' + block.text));
        const matched = [...keys].filter(term => words.has(term));
        return matched.length >= Math.min(2, keys.size) || matched.some(term => /^[a-z][\w]{1,}$/u.test(term));
      })
      .filter(block => !metrics || metrics.some(metric => new RegExp('\\b' + metric + '\\b', 'i').test(block.text)))
      .map(block => ({ ...block, excerpt: excerptForQuestion(block.text, question) }));
  };
}

module.exports = { buildSearch, indexMaterials, excerptForQuestion, lookupTerms, needsTopic, recentTopic };
