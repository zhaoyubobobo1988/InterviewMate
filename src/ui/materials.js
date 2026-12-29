(() => {
  if (window.location?.search !== '?standalone') return;
  const api = window.workbench;
  const $ = id => document.getElementById(id);
  let state, cloud = false, busy = false;

  function renderSwitches() {
    const count = state?.documents.length || 0;
    $('materials-home').hidden = !count;
    $('materials-home-label').textContent = '随题发送 ' + count + ' 份全文';
    for (const id of ['materials-enabled', 'materials-home-enabled']) {
      $(id).checked = Boolean(state?.activeId);
      $(id).disabled = busy || !cloud || !count;
    }
    $('materials-fields').disabled = busy || !state;
    $('materials-state').textContent = !count ? '请先添加资料' : !cloud ? '请先在设置中启用云端回答'
      : state.activeId ? '已开启 · 下次提问将附上 ' + count + ' 份全文' : '已关闭 · 资料仅保留在本机';
  }

  function edit(item) {
    $('material-title').textContent = item ? '编辑 Markdown 原文' : '新建 Markdown 资料';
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
    for (const item of state.documents) {
      total += item.text.length;
      const row = document.createElement('li');
      const info = document.createElement('div');
      info.className = 'kb-info';
      info.textContent = item.name + ' · ' + item.text.length.toLocaleString() + ' 字符';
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
      $('materials-message').textContent = '';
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
        return change(() => api.enableMaterials(enabled));
      };
    }
    return change(() => api.listMaterials());
  }

  window.MaterialsUI = {
    init,
    get activeId() { return state?.activeId; },
    setCloud(enabled) {
      cloud = enabled;
      if (state) state.activeId = undefined;
      renderSwitches();
    },
  };
})();
