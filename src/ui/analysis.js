(() => {
  if (window.location?.search !== '?standalone') return;
  const api = window.workbench;
  const $ = id => document.getElementById(id);
  const dialog = $('analysis-dialog'), sources = $('analysis-sources'), start = $('analysis-start');
  const state = $('analysis-state'), output = $('analysis-output'), stop = $('analysis-stop');
  let record, running, cancelled, result, selected;

  function display(text) {
    result = text;
    output.hidden = !text;
    if (text) renderAnswerText(output, text);
    else output.replaceChildren();
  }

  function open(scene) {
    record = scene;
    const profile = !record;
    const enabled = codexEnabled;
    $('analysis-title').textContent = profile ? 'AI 整理资料' : '面试复盘';
    const note = profile ? '选择资料生成个人画像、项目摘要和技术栈。核对后可另存为 Markdown，原资料会保留。'
      : 'Codex 将按题核对你实际说了什么、漏了什么，并选一道题给出口述改写和模拟追问。仅发送本场双方转写，不附录音、AI 参考答案或知识库。复盘保存在本场记录和完整备份中。';
    $('analysis-note').textContent = note + (enabled ? '点击生成后，文字将经本机 Codex 发送到云端。长文本分批处理并汇总，会消耗多次模型额度。' : '');
    $('analysis-edit').hidden = true;
    $('analysis-remember').hidden = !record?.review || !enabled;
    state.textContent = enabled ? '' : '生成复盘需要先在设置中选择本机 Codex';
    sources.hidden = !profile;
    sources.replaceChildren();
    start.disabled = !enabled;
    start.textContent = record?.review ? '重新生成并替换' : '发送并生成';
    if (profile) {
      const items = [];
      const update = () => {
        selected = [];
        for (const { check, item } of items) {
          if (check.checked) selected.push(item.name);
        }
        start.disabled = !selected.length;
      };
      for (const [i, item] of window.MaterialsUI.documents.entries()) {
        if (window.MaterialsUI.role && !window.MaterialsUI.role.names.includes(item.name)) continue;
        const row = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = !/^个人画像(?: \d+)?\.md$/u.test(item.name);
        check.onchange = update;
        const label = document.createElement('span');
        label.textContent = '[资料' + (i + 1) + '] ' + item.name + ' · ' + item.text.length.toLocaleString() + ' 字符';
        items.push({ check, item });
        row.append(check, label);
        sources.append(row);
      }
      update();
    }
    display(record?.review || '');
    dialog.showModal();
  }

  $('materials-profile').onclick = () => open();
  $('history-review').onmousedown = event => event.preventDefault();
  $('history-review').onclick = () => historyRecord.chat ? window.LocalHistory.reviewAction() : open(historyRecord);
  $('analysis-remember').onmousedown = event => event.preventDefault();
  $('analysis-remember').onclick = () => {
    const selection = window.getSelection();
    const chosen = output.contains(selection.anchorNode) && output.contains(selection.focusNode) ? selection.toString().trim() : '';
    const advice = chosen || result.match(/【下次提醒】[\s*：:]*([^\r\n]+)/u)?.[1].trim();
    if (!advice || advice.length > 400) {
      state.textContent = '请在复盘正文中选中 400 字符以内的建议，再点「带入岗位提醒」。';
      return;
    }
    dialog.close();
    window.MaterialsUI.addReview(advice);
  };
  $('analysis-edit').onclick = () => {
    dialog.close();
    window.MaterialsUI.newProfile(result);
  };
  api.onAnalysis(event => {
    if (event.scene) return window.LocalHistory.progress(event);
    if (!running || cancelled) return;
    if (event.step) state.textContent = event.step < event.total ? '分批整理中 · ' + event.step + '/' + event.total
      : event.total > 1 ? '正在汇总…' : '正在生成…';
    if (event.delta) display(result + event.delta);
  });
  start.onclick = async () => {
    running = true;
    cancelled = false;
    sources.disabled = start.disabled = $('analysis-edit').hidden = $('analysis-remember').hidden = true;
    stop.hidden = false;
    state.textContent = '正在准备文字…';
    display('');
    try {
      const text = await api.analyze(record ? { kind: 'review', id: record.id } : { kind: 'profile', names: selected });
      display(text);
      if (record) {
        record.review = text;
        window.LocalHistory.showReview(record);
        state.textContent = '已保存到本场记录';
        start.textContent = '重新生成并替换';
      } else {
        state.textContent = '草稿尚未保存，请核对原文和数字';
        $('analysis-edit').hidden = false;
        start.textContent = '重新生成';
      }
    } catch (error) {
      display(record?.review || '');
      state.textContent = cancelled ? '已停止，未保存新内容' : error.message;
    } finally {
      running = sources.disabled = start.disabled = false;
      $('analysis-remember').hidden = !record?.review || !codexEnabled;
      stop.hidden = true;
    }
  };
  stop.onclick = () => {
    cancelled = true;
    state.textContent = '正在停止…';
    api.stopAnalysis().catch(error => { state.textContent = error.message; });
  };
  $('analysis-close').onclick = () => running ? stop.click() : dialog.close();
  dialog.oncancel = event => { if (running) { event.preventDefault(); stop.click(); } };
})();
