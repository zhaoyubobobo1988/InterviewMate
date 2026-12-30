(() => {
  if (window.location?.search !== '?standalone') return;
  const $ = id => document.getElementById(id);
  const timeline = $('history-timeline'), turns = $('history-turns'), report = $('history-report');
  const talkTab = $('history-talk-tab'), reviewTab = $('history-review-tab');

  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createSession(entry) {
    const when = new Date(entry.startedAt).toLocaleString('zh-CN', {
      year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    const title = entry.preview?.replace(/\s+/g, ' ').trim().split(/(?<=[？?])/, 1)[0]
      || (entry.questionCount ? '暂无文字转写' : '未记录到发言');
    const seconds = entry.elapsedSeconds;
    const duration = seconds == null ? '' : ' · ' + (seconds && seconds % 60 === 0 ? seconds / 60 + ' 分钟' : durationText(seconds));
    const toggle = element('button', 'history-card');
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', 'history-detail');
    const heading = element('strong', 'history-card-title', title);
    heading.dir = 'auto';
    const footer = element('span', 'history-card-footer');
    const state = element('span', 'history-badge', entry.hasReview ? '已复盘' : entry.endedAt ? '已结束' : '未结束');
    state.dataset.reviewed = String(entry.hasReview);
    footer.append(element('span', '', entry.questionCount + ' 段'), state);
    toggle.append(heading, element('span', 'history-card-date', when + duration), footer);
    const session = { id: entry.id, toggle, title, when, duration, state };
    toggle.onclick = () => toggleHistorySession(session);
    return session;
  }

  function selectTab(review) {
    if (review) clearHistoryAudio();
    talkTab.setAttribute('aria-selected', String(!review));
    reviewTab.setAttribute('aria-selected', String(review));
    talkTab.tabIndex = review ? -1 : 0;
    reviewTab.tabIndex = review ? 0 : -1;
    timeline.hidden = review;
    report.hidden = !review;
  }
  talkTab.onclick = () => selectTab(false);
  reviewTab.onclick = () => selectTab(true);
  $('history-tabs').onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const review = event.key === 'End' || (event.key !== 'Home' && report.hidden);
    selectTab(review);
    (review ? reviewTab : talkTab).focus();
  };

  function appendReferences(node, text) {
    let offset = 0;
    for (const match of text.matchAll(/\[片段\s*(\d+)\]/g)) {
      const target = turns.children[Number(match[1]) - 1];
      if (!target) continue;
      const link = element('button', 'history-reference', match[0]);
      link.type = 'button';
      link.title = '回看这段原话';
      link.onclick = () => {
        selectTab(false);
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      };
      node.append(text.slice(offset, match.index), link);
      offset = match.index + match[0].length;
    }
    node.append(text.slice(offset));
  }

  function showReview(record) {
    const roles = new Set(record.questions.filter(q => q.transcript?.trim()).map(q => q.presentation?.speaker));
    const complete = record.endedAt && roles.has('candidate') && roles.has('interviewer');
    const action = $('history-review');
    action.hidden = !complete;
    action.textContent = record.review ? '带入提醒或重新生成' : '生成复盘';
    const output = $('history-report-text');
    const note = $('history-report-note');
    if (record.review) {
      historySession.state.textContent = '已复盘';
      historySession.state.dataset.reviewed = 'true';
      $('history-report-title').textContent = '本场复盘已保存';
      note.textContent = '点击片段编号，可回到现场对话核对原话。';
      renderAnswerText(output, record.review, undefined, appendReferences);
    } else {
      output.replaceChildren();
      $('history-report-title').textContent = complete ? '用 Codex 复盘本场回答' : '暂时无法复盘';
      note.textContent = !record.endedAt ? '这场面试尚未结束。' : !complete
        ? '需要面试官和我的两路文字转写。这场记录缺少其中一方或双方的发言，无法核对实际回答。'
        : '逐题分析实际回答、遗漏要点和改进建议。确认后只发送本场双方转写，不含录音或 AI 参考回答。';
    }
    report.scrollTop = 0;
  }

  function turn(record, question, index) {
    const speaker = question.presentation?.speaker;
    const me = speaker === 'candidate', interviewer = speaker === 'interviewer';
    const item = element('article', 'history-turn');
    item.tabIndex = -1;
    item.dataset.speaker = speaker || 'unknown';
    const head = element('div', 'history-turn-head');
    const mark = element('span', 'history-mark', me ? '我' : interviewer ? '问' : '录');
    mark.setAttribute('aria-hidden', 'true');
    const label = me ? '我' : interviewer ? '面试官' : '未标注角色';
    head.append(mark, element('strong', '', label), element('span', '', '片段 ' + (index + 1)));
    if (question.audioRecordedAt) {
      const time = element('time', '', new Date(question.audioRecordedAt).toLocaleTimeString('zh-CN', { hour12: false }));
      time.title = '录音保存时间';
      head.append(time);
    }
    const text = question.transcript?.trim() || (!speaker && question.text) || '未识别到文字';
    const words = element('p', 'history-words', text);
    words.dir = 'auto';
    item.append(head, words);
    if (question.hasAudio) {
      const actions = element('div', 'history-clip');
      const play = element('button', 'text-button', '播放录音');
      play.onclick = () => playHistoryAudio(question, item);
      const save = element('button', 'text-button', '下载');
      save.onclick = () => window.workbench.saveInterviewAudio(record.id, question.id).catch(error => toast(error.message));
      play.setAttribute('aria-label', '播放片段 ' + (index + 1) + ' 的录音');
      save.setAttribute('aria-label', '下载片段 ' + (index + 1) + ' 的录音');
      actions.append(play, save);
      head.append(actions);
    }
    if (question.answer && !me) {
      const fold = element('details', 'history-suggestion');
      const display = question.presentation;
      const summary = element('summary', '', 'AI 参考回答');
      if (display?.code) summary.append(element('span', '', languageLabel(display.code, display.chinese)));
      fold.append(summary);
      if (question.text && question.text.trim() !== text) {
        fold.append(element('p', 'history-prompt', '提问内容 · ' + question.text));
      }
      // Only format model output when the user opens it, even for long interviews.
      fold.ontoggle = () => {
        if (!fold.open) return;
        fold.ontoggle = null;
        const answer = element('div', 'answer-body');
        renderAnswerText(answer, question.answer, display);
        fold.append(answer);
      };
      item.append(fold);
    }
    return item;
  }

  function show(session, record) {
    const { questions } = record;
    $('history-title').textContent = session.title;
    $('history-title').title = session.title;
    const state = record.endedAt ? '已结束' : '未结束';
    $('history-meta').textContent = session.when + session.duration + ' · ' + questions.length + ' 段 · ' + state;
    $('history-meta').title = '场次 ID ' + record.id;
    const labeled = questions.filter(q => q.presentation?.speaker).length;
    $('history-dialogue').hidden = !record.endedAt || !labeled;
    const hint = $('history-hint');
    hint.hidden = labeled === questions.length;
    hint.textContent = labeled ? '未标注角色的片段会保留在这里，不参与问答导出和复盘。'
      : '这场记录没有区分面试官和我，无法导出双方问答。可以用「完整备份 ZIP」保存原始记录。';
    questions.forEach((q, index) => turns.append(turn(record, q, index)));
    if (!questions.length) turns.append(element('p', 'history-no-turns', '这场面试没有记录到发言。'));
    showReview(record);
    selectTab(false);
  }

  window.LocalHistory = { createSession, show, showReview };
})();
