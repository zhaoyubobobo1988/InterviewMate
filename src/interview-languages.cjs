const INTERVIEW_LANGUAGES = [
  ['zh', '中文', 'Chinese'],
  ['en', '英语', 'English'],
  ['yue', '粤语', 'Cantonese', '书面粤语（Cantonese，口语表达）'],
  ['ja', '日语', 'Japanese'],
  ['ko', '韩语', 'Korean'],
  ['de', '德语', 'German'],
  ['fr', '法语', 'French'],
  ['es', '西班牙语', 'Spanish'],
  ['pt', '葡萄牙语', 'Portuguese'],
  ['it', '意大利语', 'Italian'],
  ['ru', '俄语', 'Russian'],
  ['ar', '阿拉伯语', 'Arabic'],
  ['id', '印度尼西亚语', 'Indonesian'],
  ['ms', '马来语', 'Malay'],
  ['th', '泰语', 'Thai'],
  ['vi', '越南语', 'Vietnamese'],
  ['fil', '菲律宾语', 'Filipino'],
  ['hi', '印地语', 'Hindi'],
  ['tr', '土耳其语', 'Turkish'],
  ['fa', '波斯语', 'Persian'],
  ['nl', '荷兰语', 'Dutch'],
  ['sv', '瑞典语', 'Swedish'],
  ['da', '丹麦语', 'Danish'],
  ['fi', '芬兰语', 'Finnish'],
  ['pl', '波兰语', 'Polish'],
  ['cs', '捷克语', 'Czech'],
  ['el', '希腊语', 'Greek'],
  ['hu', '匈牙利语', 'Hungarian'],
  ['mk', '马其顿语', 'Macedonian'],
  ['ro', '罗马尼亚语', 'Romanian'],
].map(([code, name, english, promptName = `${name}（${english}）`]) => ({ code, name, english, promptName }));

function answerLanguage(code = 'zh', chinese = code !== 'zh') {
  const language = INTERVIEW_LANGUAGES.find(item => item.code === code);
  if (!language || typeof chinese !== 'boolean') throw new Error('请选择有效的面试语言和中文对照方式');
  const compare = code !== 'zh' && chinese;
  // Keep the existing wire fields and the full custom prompt budget. The last
  // label selects the server's fixed bilingual format, even for custom styles.
  const suffix = code === 'zh' ? '' : compare
    ? ` · 用${language.promptName}作答 · 逐句中文对照`
    : ` · 仅用${language.promptName}作答`;
  return { suffix, presentation: { code, chinese: compare } };
}

module.exports = { INTERVIEW_LANGUAGES, answerLanguage };
