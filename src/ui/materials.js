(() => {
  if (window.location?.search !== '?standalone') return;
  const api = window.workbench;
  const $ = id => document.getElementById(id);
  let state, cloud = false, busy = false, codex = false;
  const mode = () => codex ? $('materials-mode').value : 'full';

  function renderSwitches() {
    const count = state?.documents.length || 0;
    $('materials-profile').hidden = !codex;
    $('materials-profile').disabled = !count;
    $('materials-home').hidden = !count;
    $('materials-mode-field').hidden = !codex;
    const method = mode();
    const summary = method === 'smart' ? '本机检索并发送片段' : method === 'tool' ? '允许 Codex 检索' : '随题发送 ' + count + ' 份全文';
    $('materials-home-label').textContent = summary;
    const policy = method === 'smart' ? '先在本机检索，向 Codex 发送最多 4 段相关原文，页面同步显示出处。'
      : method === 'tool' ? '允许 Codex 每题查询一次本机知识库，最多返回 4 段原文，等待时间通常更长。'
        : '向当前云端模型发送下方全部资料正文，资料越长，每题的输入费用可能越高。';
    $('materials-note').textContent = '开启后，手动和自动提问都会' + policy + '请先核对隐私信息。';
    for (const id of ['materials-enabled', 'materials-home-enabled']) {
      $(id).checked = Boolean(state?.activeId);
      $(id).disabled = busy || !cloud || !count;
    }
    $('materials-fields').disabled = busy || !state;
    $('materials-state').textContent = !count ? '请先添加资料' : !cloud ? '请先在设置中启用云端回答'
      : state.activeId ? '已开启 · ' + summary : '已关闭 · 提问时不附带资料';
  }

  function edit(item) {
    $('material-title').textContent = item ? '编辑本机副本' : '新建 Markdown 资料';
    $('material-name').readOnly = Boolean(item);
    $('material-name').value = item?.name || '';
    $('material-text').value = item?.text || '';
    $('material-error').textContent = '';
    $('material-dialog').showModal();
    $(item ? 'material-text' : 'material-name').focus();
  }

  function renderList() {
    const list = $('materials-list');
    list.replaceChildren();
    let total = 0;
    for (const [i, item] of state.documents.entries()) {
      total += item.text.length;
      const row = document.createElement('li');
      const info = document.createElement('div');
      info.className = 'kb-info';
      info.textContent = '[资料' + (i + 1) + '] ' + item.name + ' · ' + item.text.length.toLocaleString() + ' 字符';
      const preview = document.createElement('small');
      preview.textContent = item.text.slice(0, 130);
      info.append(preview);
      const review = document.createElement('button');
      review.className = 'button secondary';
      review.textContent = '预览与编辑';
      review.onclick = () => edit(item);
      const remove = document.createElement('button');
      remove.className = 'button quiet';
      remove.textContent = '移除';
      remove.onclick = () => change(() => api.removeMaterial(item.name));
      row.append(info, review, remove);
      list.append(row);
    }
    $('materials-count').textContent = state.documents.length + ' 份 · ' + total.toLocaleString() + ' 字符';
    $('materials-empty').hidden = Boolean(state.documents.length);
  }

  async function change(action, message = '') {
    busy = true;
    renderSwitches();
    $('materials-message').textContent = message;
    try {
      const next = await action();
      if (next) {
        state = next;
        renderList();
      }
      $('materials-message').textContent = next?.warnings?.join('。') || '';
    } catch (error) {
      if ($('material-dialog').open) $('material-error').textContent = error.message;
      else {
        $('materials-message').textContent = error.message;
        if ($('local-knowledge').hidden) toast(error.message);
      }
    } finally {
      busy = false;
      renderSwitches();
    }
  }

  function init() {
    $('materials-mode').onchange = () => state?.activeId ? change(() => api.enableMaterials(false)) : renderSwitches();
    $('materials-import').onclick = () => change(() => api.importMaterials(), '正在本机读取文件…');
    $('materials-paste').onclick = () => edit();
    $('material-close').onclick = () => $('material-dialog').close();
    $('material-form').onsubmit = async event => {
      event.preventDefault();
      const name = $('material-name').value.trim();
      if (!$('material-name').readOnly && state.documents.some(item => item.name === name)) {
        $('material-error').textContent = '已有同名资料，请更换名称或编辑原文。';
        return;
      }
      $('material-save').disabled = true;
      await change(async () => {
        const next = await api.saveMaterial({ name, text: $('material-text').value });
        $('material-dialog').close();
        return next;
      });
      $('material-save').disabled = false;
    };
    for (const id of ['materials-enabled', 'materials-home-enabled']) {
      $(id).onchange = () => {
        const enabled = $(id).checked;
        return change(() => api.enableMaterials(enabled, mode()));
      };
    }
    return change(() => api.listMaterials());
  }

  window.MaterialsUI = {
    init,
    get documents() { return state.documents; },
    newProfile(text) {
      edit();
      let name = '个人画像.md';
      for (let n = 2; state.documents.some(item => item.name === name); n++) name = '个人画像 ' + n + '.md';
      $('material-name').value = name;
      $('material-text').value = text;
      $('material-title').textContent = '核对 AI 整理结果';
    },
    get activeId() { return state?.activeId; },
    setCloud(enabled, provider) {
      cloud = enabled;
      codex = provider === 'codex';
      if (state) state.activeId = undefined;
      renderSwitches();
    },
  };
})();
