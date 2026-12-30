(() => {
  if (window.location?.search !== '?standalone') return;
  const api = window.workbench;
  const $ = id => document.getElementById(id);
  let state, cloud = false, busy = false, codex = false;
  const mode = () => codex ? $('materials-mode').value : 'full';
  const selectedRole = () => codex && state?.selectedRole ? state.roles.find(r => r.name === state.selectedRole) : undefined;
  const dialog = $('role-dialog');
  let editingRole;
  let conversation, preparation;

  function prepare() {
    preparation = undefined;
    if (!conversation || !state?.activeId || mode() !== 'native') return;
    const count = selectedRole()?.names.length ?? state.documents.length;
    if (!count) return;
    const request = preparation = { status: 'Codex 正在预读…' };
    const start = performance.now();
    api.prepareMaterials(state.activeId, conversation).then(result => {
      if (preparation !== request) return;
      request.status = 'Codex 已读 ' + result.count + '/' + count + ' 份 · ' +
        ((performance.now() - start) / 1000).toFixed(1) + ' 秒';
      renderSwitches();
    }, error => {
      if (preparation !== request) return;
      request.status = '预读失败 · ' + error.message;
      renderSwitches();
      toast(request.status);
    });
  }

  function renderRole() {
    $('roles-panel').hidden = !codex;
    if (!codex || !state) return;
    const role = selectedRole();
    $('role-select').replaceChildren(new Option('全部资料 · 不限岗位', ''),
      ...state.roles.map(item => new Option(item.name, item.name)));
    $('role-select').value = state.selectedRole;
    $('role-edit').hidden = !role;
    $('role-preview').hidden = !role;
    $('role-summary').textContent = role
      ? '已选 ' + role.names.length + ' 份资料。启用后，Codex 可使用画像与复盘提醒。切换岗位需重新启用。'
      : '不同岗位可以选用不同的简历、项目和岗位要求。新建岗位后，可用 Codex 提炼常驻画像。';
    renderAnswerText($('role-profile-preview'), role?.profile || '暂未填写');
    renderAnswerText($('role-notes-preview'), role?.notes || '可从面试记录的复盘中添加');
  }

  function renderSwitches() {
    const role = selectedRole();
    const count = role ? role.names.length : state?.documents.length || 0;
    const available = count || role?.profile || role?.notes;
    $('materials-profile').hidden = !codex;
    $('materials-profile').disabled = !count;
    $('materials-home').hidden = !available;
    $('materials-mode-field').hidden = !codex;
    const method = mode();
    const summary = !count ? '仅岗位背景' : method === 'native'
      ? preparation?.status || (conversation ? 'Codex 预读 ' : 'Codex 可查阅 ') + count + ' 份'
      : method === 'smart' ? '本机检索并发送片段' : method === 'tool' ? '允许 Codex 检索' : '随题发送 ' + count + ' 份全文';
    $('materials-home-label').textContent = role && !preparation ? role.name + ' · ' + summary : summary;
    $('materials-home-label').title = method === 'native' && count
      ? (role?.name || '全部资料') + ' · ' + count + ' 份。启用后 Codex 可读取正文，连续对话时立即预读并使用账号额度。'
      : $('materials-home-label').textContent;
    const policy = !count ? '只发送岗位、画像和提醒。' : method === 'smart' ? '先在本机检索，向 Codex 发送最多 4 段相关原文，页面同步显示出处。'
      : method === 'tool' ? '允许 Codex 每题查询一次本机知识库，最多返回 4 段原文，等待时间通常更长。'
        : '向当前云端模型发送' + (role ? '所选岗位的' : '下方全部') + '资料正文，资料越长，每题的输入费用可能越高。';
    $('materials-note').textContent = method === 'native'
      ? '启用资料和连续对话后会立即请求 Codex 预读本场所选资料，使用账号额度。之后由 Codex 记住对话、按需查原文。关闭连续对话时仅单题查阅。请先核对隐私信息。'
      : available ? '开启后，手动和自动提问都会' + policy + '请先核对隐私信息。'
      : '请先添加资料' + (codex ? '或填写岗位画像' : '') + '，再选择是否随题发送。';
    for (const id of ['materials-enabled', 'materials-home-enabled']) {
      $(id).checked = Boolean(state?.activeId);
      $(id).disabled = busy || !cloud || !available;
    }
    $('materials-fields').disabled = busy || !state;
    $('materials-state').textContent = !available ? '请先添加资料' : !cloud ? '请先在设置中启用云端回答'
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
    renderRole();
    const role = selectedRole();
    const list = $('materials-list');
    list.replaceChildren();
    let total = 0;
    for (const [i, item] of state.documents.entries()) {
      total += item.text.length;
      const row = document.createElement('li');
      const info = document.createElement('div');
      info.className = 'kb-info';
      info.textContent = '[资料' + (i + 1) + '] ' + item.name + ' · ' + item.text.length.toLocaleString() + ' 字符';
      if (role) info.textContent += role.names.includes(item.name) ? ' · 本岗位已选' : ' · 本岗位未选';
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
        prepare();
        renderList();
      }
      $('materials-message').textContent = next?.warnings?.join('。') || '';
    } catch (error) {
      if (dialog.open) $('role-status').textContent = error.message;
      else if ($('material-dialog').open) $('material-error').textContent = error.message;
      else {
        $('materials-message').textContent = error.message;
        if ($('local-knowledge').hidden) toast(error.message);
      }
    } finally {
      busy = false;
      if (state) $('role-select').value = state.selectedRole;
      renderSwitches();
    }
  }

  function editRole(role, suggestion = '') {
    editingRole = role?.name;
    $('role-title').textContent = role ? '编辑岗位' : '新建岗位';
    $('role-remove').hidden = !role;
    $('role-name').value = role?.name || '';
    $('role-profile').value = role?.profile || '';
    $('role-notes').value = [role?.notes, suggestion].filter(Boolean).join('\n');
    $('role-status').textContent = suggestion ? '已加入复盘草稿，请核对岗位和提醒后保存。' : '';
    const list = $('role-options');
    list.textContent = state.documents.length ? '' : '尚无资料。可先填写画像，稍后导入文件。';
    for (const item of state.documents) {
      const line = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = item.name;
      check.checked = Boolean(role?.names.includes(item.name));
      line.append(check, item.name);
      list.append(line);
    }
    $('role-generate').disabled = !state.documents.length;
    dialog.showModal();
    $(suggestion ? 'role-notes' : 'role-name').focus();
  }

  const checkedNames = () => Array.from($('role-options').querySelectorAll('input:checked'), item => item.value);

  async function generateBrief() {
    const names = checkedNames(), role = $('role-name').value.trim();
    const status = $('role-status'), profile = $('role-profile');
    if (!role || !names.length) {
      status.textContent = '请填写岗位名称并勾选需要发送的资料。';
      return;
    }
    if (profile.value && !confirm('生成成功后会替换当前画像草稿，保存后生效。继续生成？')) return;
    $('role-fields').disabled = $('role-save').disabled = $('role-remove').disabled = true;
    $('role-stop').hidden = false;
    status.textContent = 'Codex 正在整理所选资料…';
    try {
      profile.value = await api.analyze({ kind: 'brief', names, role });
      status.textContent = '画像草稿尚未保存，请核对后再使用。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      $('role-fields').disabled = $('role-save').disabled = $('role-remove').disabled = false;
      $('role-stop').hidden = true;
    }
  }

  async function saveRole(action, role) {
    $('role-save').disabled = $('role-remove').disabled = $('role-fields').disabled = true;
    await change(async () => {
      const next = await api.changeRole({ action, name: editingRole, role });
      dialog.close();
      toast(action === 'remove' ? '已删除岗位，原资料保留' : '已选用「' + role.name + '」，请按需启用面试资料');
      return next;
    });
    $('role-save').disabled = $('role-remove').disabled = $('role-fields').disabled = false;
  }

  function init() {
    $('role-select').onchange = () => change(() => api.changeRole({ action: 'select', name: $('role-select').value }));
    $('role-new').onclick = () => editRole();
    $('role-edit').onclick = () => editRole(selectedRole());
    $('role-generate').onclick = generateBrief;
    $('role-stop').onclick = () => api.stopAnalysis().catch(error => { $('role-status').textContent = error.message; });
    $('role-close').onclick = () => dialog.requestClose();
    dialog.oncancel = event => {
      if ($('role-fields').disabled) {
        event.preventDefault();
        if (!$('role-stop').hidden) $('role-stop').click();
      }
    };
    $('role-remove').onclick = () => {
      if (confirm('删除「' + editingRole + '」的画像和提醒？原资料会保留。')) return saveRole('remove');
    };
    $('role-form').onsubmit = event => {
      event.preventDefault();
      return saveRole('save', {
        name: $('role-name').value.trim(), names: checkedNames(),
        profile: $('role-profile').value.trim(), notes: $('role-notes').value.trim(),
      });
    };
    $('materials-mode').onchange = async () => {
      await change(() => api.enableMaterials(false));
      resetAutomaticQuestions();
      renderConversation(conversation);
    };
    $('materials-import').onclick = () => change(() => api.importMaterials(), '正在本机读取文件…');
    $('materials-folder').onclick = () => change(() => api.importFolder(), '正在本机读取文件夹…');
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
    get role() { return selectedRole(); },
    addReview(suggestion) { editRole(selectedRole(), suggestion); },
    newProfile(text) {
      edit();
      let name = '个人画像.md';
      for (let n = 2; state.documents.some(item => item.name === name); n++) name = '个人画像 ' + n + '.md';
      $('material-name').value = name;
      $('material-text').value = text;
      $('material-title').textContent = '核对 AI 整理结果';
    },
    get activeId() { return state?.activeId; },
    get native() { return mode() === 'native'; },
    setConversation(id) {
      if (conversation === id) return;
      conversation = id;
      prepare();
      renderSwitches();
    },
    setCloud(enabled, provider) {
      preparation = undefined;
      cloud = enabled;
      codex = provider === 'codex';
      if (state) {
        state.activeId = undefined;
        renderList();
      }
      renderSwitches();
    },
  };
})();
