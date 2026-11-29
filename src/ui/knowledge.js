(() => {
  const $ = id => document.getElementById(id);
  let state, selectedId, renameMode = false, editingDocumentId;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function report(error) { $('kb-import-status').textContent = error.message; }
  function selected() { return state.collections.find(collection => collection.id === selectedId); }
  function referenceList(sources) {
    const list = element('div', 'knowledge-references');
    for (const source of sources) {
      const item = element('div', 'knowledge-reference');
      item.append(element('p', 'reference-title', `[${source.citation}] ${source.title} · ${source.collectionName} · 片段 ${source.chunk}`), element('blockquote', '', source.text));
      list.append(item);
    }
    return list;
  }
  function refresh(snapshot) {
    state = snapshot;
    if (!selected()) selectedId = state.collections[0]?.id;
    $('kb-enabled').checked = state.settings.enabled; $('kb-top-k').value = state.settings.topK; $('kb-strict').checked = state.settings.strict;
    $('kb-count').textContent = state.collections.length;
    $('kb-collection-list').replaceChildren();
    for (const collection of state.collections) {
      const row = element('div', `kb-collection${collection.id === selectedId ? ' selected' : ''}`);
      const button = element('button', 'kb-collection-select'); button.type = 'button';
      button.append(element('strong', '', collection.name), element('small', '', `${collection.documents.length} 份资料`));
      button.onclick = () => { selectedId = collection.id; refresh(state); };
      const label = element('label', 'kb-collection-toggle');
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = collection.enabled; checkbox.setAttribute('aria-label', `启用知识库：${collection.name}`);
      checkbox.onchange = async () => {
        checkbox.disabled = true;
        try { refresh(await window.workbench.updateKnowledge({ id: collection.id, name: collection.name, enabled: checkbox.checked })); }
        catch (error) { refresh(state); report(error); }
      };
      label.append(checkbox); row.append(button, label); $('kb-collection-list').append(row);
    }
    const collection = selected();
    for (const id of ['kb-rename', 'kb-remove']) $(id).disabled = !collection;
    $('kb-import').disabled = false; $('kb-note').disabled = false;
    $('kb-import').textContent = collection ? '导入文件 ↗' : '导入第一份资料 ↗';
    $('kb-name').textContent = collection?.name || '从一份资料开始';
    $('kb-summary').textContent = collection ? `${collection.documents.length} 份资料 · ${collection.enabled ? '已勾选参与检索' : '未勾选，不参与检索'}` : '直接选择文件，导入成功后会自动建立“我的资料”，不用先建库。';
    $('kb-documents').replaceChildren();
    if (!collection?.documents.length) {
      const empty = element('div', 'kb-empty');
      if (collection) empty.textContent = '这里还没有资料。导入一份文档，或写下你的第一条笔记。';
      else {
        empty.append(element('span', 'kb-empty-symbol', '↥'), element('h3', '', '导入你的项目介绍或学习笔记'), element('p', '', '选择 PDF、Word、Markdown 或 TXT 文件，资料会保存在本机。'));
        const button = element('button', 'button primary', '选择文件并导入'); button.type = 'button'; button.onclick = () => $('kb-import').click(); empty.append(button);
      }
      $('kb-documents').append(empty);
    }
    for (const doc of collection?.documents || []) {
      const row = element('div', 'kb-document-row');
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = doc.enabled; checkbox.setAttribute('aria-label', `启用资料：${doc.title}`);
      checkbox.onchange = async () => {
        checkbox.disabled = true;
        try { refresh(await window.workbench.enableKnowledgeDocument({ collectionId: collection.id, documentId: doc.id, enabled: checkbox.checked })); }
        catch (error) { refresh(state); report(error); }
      };
      const info = element('div', 'kb-document-info');
      info.append(element('strong', '', doc.title), element('small', '', `${doc.format.toUpperCase()} · ${doc.characters.toLocaleString()} 字符 · ${new Date(doc.updatedAt).toLocaleDateString('zh-CN')}`));
      const edit = element('button', 'text-button', '查看 / 编辑'); edit.type = 'button'; edit.onclick = () => openDocument(doc.id).catch(report);
      const remove = element('button', 'text-button danger-text', '删除'); remove.type = 'button';
      remove.onclick = async () => {
        if (!window.confirm(`删除资料“${doc.title}”？本机保存的正文将被移除，原始文件不会删除。`)) return;
        try { refresh(await window.workbench.deleteKnowledgeDocument({ collectionId: collection.id, documentId: doc.id })); }
        catch (error) { report(error); }
      };
      row.append(checkbox, info, edit, remove); $('kb-documents').append(row);
    }
    $('kb-search-results').replaceChildren();
  }
  async function openDocument(id) {
    const collection = selected();
    editingDocumentId = id;
    const document = id ? await window.workbench.getKnowledgeDocument({ collectionId: collection.id, documentId: id }) : { title: '', text: '' };
    $('kb-document-dialog-title').textContent = id ? '查看 / 编辑资料' : '写一条资料';
    $('kb-document-title').value = document.title; $('kb-document-text').value = document.text; $('kb-document-error').textContent = '';
    $('kb-document-dialog').showModal();
  }
  async function refreshServerDocuments() {
    if ($('kb-server-fields').disabled) return;
    const toggle = $('kb-server-enabled');
    try {
      const result = await window.workbench.listServerKnowledge();
      toggle.checked = result.enabled;
      const ready = result.documents.length && result.documents.every(item => item.index_status === 'ready');
      toggle.disabled = !ready && !result.enabled;
      const labels = { queued: '排队中', processing: '索引处理中', ready: '可检索', failed: '处理失败，可重新上传' };
      $('kb-server-documents').replaceChildren(...result.documents.map(document => {
        const previous = document.active_revision_id && document.index_status !== 'ready' ? '，上一版本可检索' : '';
        const row = element('li', '', `${document.filename} · ${labels[document.index_status] || document.index_status}${previous}`);
        if (document.index_status === 'failed') {
          const retry = element('button', 'button quiet', '重新上传处理');
          retry.type = 'button';
          retry.onclick = async () => {
            retry.disabled = true;
            try {
              if (await window.workbench.uploadServerKnowledge(document.kind, document.document_id)) await refreshServerDocuments();
            } catch (error) { $('kb-server-status').textContent = error.message; }
            finally { retry.disabled = false; }
          };
          row.append(retry);
        }
        return row;
      }));
      const readyCount = result.documents.filter(item => item.index_status === 'ready').length;
      $('kb-server-status').textContent = result.documents.length ? `已上传 ${result.documents.length} 份，${readyCount} 份就绪` : '尚未上传资料';
    } catch (error) {
      toggle.disabled = !toggle.checked;
      $('kb-server-documents').replaceChildren();
      $('kb-server-status').textContent = error.message;
    }
  }
  function init(snapshot, serverEnabled) {
    refresh(snapshot);
    const toggle = $('kb-server-enabled');
    toggle.checked = serverEnabled === true;
    toggle.onchange = async () => {
      const enabled = toggle.checked;
      toggle.disabled = true;
      try { toggle.checked = await window.workbench.toggleServerKnowledge(enabled); }
      catch (error) { toggle.checked = !enabled; $('kb-server-status').textContent = error.message; }
      finally { toggle.disabled = false; }
    };
    $('kb-server-refresh').onclick = refreshServerDocuments;
    const upload = $('kb-server-upload');
    upload.onclick = async () => {
      upload.disabled = true;
      try {
        if (await window.workbench.uploadServerKnowledge($('kb-server-kind').value)) await refreshServerDocuments();
      } catch (error) { $('kb-server-status').textContent = error.message; }
      finally { upload.disabled = false; }
    };
    $('kb-create').onclick = () => { renameMode = false; $('kb-collection-dialog-title').textContent = '新建知识库'; $('kb-collection-name').value = ''; $('kb-collection-dialog').showModal(); };
    $('kb-rename').onclick = () => { renameMode = true; $('kb-collection-dialog-title').textContent = '重命名知识库'; $('kb-collection-name').value = selected().name; $('kb-collection-dialog').showModal(); };
    for (const button of document.querySelectorAll('[data-close-dialog]')) button.onclick = () => $(button.dataset.closeDialog).close();
    $('kb-collection-form').onsubmit = async event => {
      event.preventDefault();
      const button = event.submitter; button.disabled = true;
      try {
        const name = $('kb-collection-name').value;
        const next = renameMode ? await window.workbench.updateKnowledge({ id: selectedId, name, enabled: selected().enabled }) : await window.workbench.createKnowledge({ name });
        if (!renameMode) selectedId = next.collections.at(-1).id;
        refresh(next); $('kb-collection-dialog').close(); $('kb-import-status').textContent = '知识库已保存到本机';
      } catch (error) { report(error); $('kb-collection-name').setCustomValidity(error.message); $('kb-collection-name').reportValidity(); }
      finally { button.disabled = false; }
    };
    $('kb-collection-name').oninput = () => $('kb-collection-name').setCustomValidity('');
    $('kb-remove').onclick = async () => {
      const collection = selected();
      if (!window.confirm(`删除知识库“${collection.name}”及其中 ${collection.documents.length} 份资料？原始文件不会删除。`)) return;
      try { refresh(await window.workbench.deleteKnowledge(collection.id)); $('kb-import-status').textContent = '知识库已删除'; }
      catch (error) { report(error); }
    };
    $('kb-note').onclick = () => openDocument().catch(report);
    $('kb-document-form').onsubmit = async event => {
      event.preventDefault();
      const button = event.submitter; button.disabled = true;
      try {
        refresh(await window.workbench.saveKnowledgeDocument({ collectionId: selectedId, documentId: editingDocumentId, title: $('kb-document-title').value, text: $('kb-document-text').value }));
        $('kb-document-dialog').close(); $('kb-import-status').textContent = '资料正文已保存到本机';
      } catch (error) { $('kb-document-error').textContent = error.message; }
      finally { button.disabled = false; }
    };
    $('kb-import').onclick = async () => {
      $('kb-import').disabled = true; $('kb-import-status').textContent = '请选择文件，随后将在本机提取文字……';
      try {
        const result = await window.workbench.importKnowledgeFiles(selectedId);
        refresh(result.snapshot);
        $('kb-import-status').textContent = result.imported || result.errors.length ? `已导入 ${result.imported} 份资料${result.errors.length ? `\n${result.errors.join('\n')}` : ''}` : '已取消导入';
      } catch (error) { report(error); }
      finally { $('kb-import').disabled = false; }
    };
    $('kb-settings-form').onsubmit = async event => {
      event.preventDefault();
      const button = event.submitter; button.disabled = true;
      try { refresh(await window.workbench.saveKnowledgeSettings({ enabled: $('kb-enabled').checked, topK: Number($('kb-top-k').value), strict: $('kb-strict').checked })); $('kb-settings-status').textContent = '已保存，用于后续问题'; }
      catch (error) { $('kb-settings-status').textContent = error.message; }
      finally { button.disabled = false; }
    };
    $('kb-search-form').onsubmit = async event => {
      event.preventDefault();
      try {
        const sources = await window.workbench.searchKnowledge($('kb-query').value);
        $('kb-search-results').replaceChildren(element('p', 'field-note', sources.length ? `找到 ${sources.length} 段相关资料${state.settings.enabled ? '' : '；当前尚未开启回答参考'}` : '没有匹配的资料。可以换用文档中的关键词，或检查资料是否已勾选。'), referenceList(sources));
      } catch (error) { $('kb-search-results').replaceChildren(element('p', 'field-note', error.message)); }
    };
  }
  function showSources(article, knowledge) {
    if (!knowledge.enabled) return;
    const details = element('details', 'answer-sources');
    details.append(element('summary', '', knowledge.sources.length ? `已向 AI 提供 ${knowledge.sources.length} 段参考资料` : `知识库未命中${knowledge.strict ? ' · 仅依据资料回答' : ''}`), referenceList(knowledge.sources));
    article.querySelector('.answer-body').before(details);
  }
  window.KnowledgeUI = { init, showSources, refreshServerDocuments };
})();
