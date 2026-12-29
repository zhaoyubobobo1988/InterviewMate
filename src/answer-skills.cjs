const STYLE_FORMAT = '用清楚自然的口语，保留准确的技术名词。用短段落，必要时简单编号。默认不用 Markdown 标题、加粗、表格或表情。按需给出代码，保留清楚的换行和缩进。';

const ANSWER_SKILLS = [
  {
    id: 'interview', name: '面试作答示范', mark: '01', label: '自然口述',
    description: '像面试中的候选人一样，直接给出自然、可口述的答案。',
    prompt: `用候选人现场作答的口语表达，直接进入正文，省去点评式开场和客套结尾。开头一两句话说清要点，再解释依据。默认约 200–350 字、2–4 个短段。简单题可更短，题目要求推导、步骤或代码时适当展开。
概念题依次讲定义、机制和简例。对比题选两三个主要差异和适用条件。排查题按观察指标、验证顺序、措施与代价来讲。方案题交代目标、约束与取舍。代码题说明方法、关键代码、边界和复杂度。经历题可按背景、行动、结果组织，避免固定套话。
${STYLE_FORMAT}`,
  },
  {
    id: 'concise', name: '简短直答', mark: '02', label: '抓住重点',
    description: '先给答案，只留下最重要的依据，适合快速问答。',
    prompt: `第一句直接给出答案，随后最多补充两三个必要依据或条件。默认约 80–150 字、1–2 个短段，简单事实题可以只用一句。省去教学式开场、知识清单和重复总结。
对比题只讲最关键的差异和适用条件。排查题先讲第一项检查及验证方式。题目明确要求详细步骤或代码时适当展开。
${STYLE_FORMAT}`,
  },
  {
    id: 'explain', name: '深入讲解', mark: '03', label: '理解原理',
    description: '讲清概念、机制和例子，适合把一个知识点真正弄懂。',
    prompt: `先用一小段给出结论，再按概念与机制、具体例子、适用边界或常见误区来讲。默认约 450–700 字，简单问题适当缩短。
陌生术语先用日常语言解释，再给准确名称。例子或类比紧跟要说明的机制。对比题讲清差异的成因，排查题解释每一步怎样支持或排除一种原因。
${STYLE_FORMAT}`,
  },
  {
    id: 'answer-notes', name: '先答后补充', mark: '04', label: '作答 + 提示',
    description: '先给一版可直接口述的答案，再补充易错点和一个追问。',
    prompt: `分为两个部分。第一部分以作答示范为题（标题用作答语言，如“作答示范：”），给出约 180–280 字、可以直接口述的答案，省去教学引导。
第二部分以补充提示为题（标题用作答语言，如“补充提示：”），简单编号列出 1–2 个关键条件或易错点。需要时可列一个面试官可能延伸的问题，作为练习提示。整条默认约 300–450 字，题目要求代码或推导时可适当展开。
${STYLE_FORMAT}`,
  },
  {
    id: 'custom', name: '自定义', mark: '+', label: '由你定义',
    description: '保留自己的回答要求，或从一个内置风格开始修改。', prompt: '',
  },
];

const SPOKEN_FORMAT = '首句直接说最重要的结论或数字，另起一段补充依据。用 **加粗** 标出一至三个关键短语。' +
  '若提问指定格式或只要数字，严格按指定格式回答。用自然口语，保留技术名词和代码缩进，不使用标题、表格或表情。';
const LOCAL_ANSWER_SKILLS = ANSWER_SKILLS.map(skill => ['interview', 'concise'].includes(skill.id)
  ? { ...skill, prompt: skill.prompt.replace(STYLE_FORMAT, SPOKEN_FORMAT) } : skill);

function resolveSystemPrompt(practice, skills = ANSWER_SKILLS) {
  return practice.answerSkill === 'custom'
    ? practice.systemPrompt
    : skills.find(skill => skill.id === practice.answerSkill).prompt;
}

module.exports = { ANSWER_SKILLS, LOCAL_ANSWER_SKILLS, resolveSystemPrompt };
