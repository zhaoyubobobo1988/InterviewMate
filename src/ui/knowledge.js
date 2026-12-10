(() => {
  const api = window.workbench;
  const $ = id => document.getElementById(id);
  const switches = () => [$('kb-home-enabled'), $('kb-server-enabled')];
  const stages = { queued: '排队中', parsing: '解析文档', chunking: '切分文本', embedding: '向量化',
    publishing: '发布索引', prepared: '已准备，等待整批发布', pending_delete: '等待整批删除', failed: '处理失败' };
  const causes = { batch_aborted: '因本批其他文件失败而停止', worker_interrupted: '任务中断，重试次数已用完', invalid_document: '文件内容无法解析', parse_failed: '解析失败', empty_document: '未提取到有效内容',
    embedding_failed: '向量化失败', indexing_unavailable: '索引服务暂时不可用',
    preprocessing_failed: '预处理失败', preprocessing_timeout: '预处理超时',
    document_too_large: '文档展开后超过处理限制', embedded_binary_in_evidence: '解析结果包含无法索引的内容', unsupported_format: '文件格式不支持', no_text: '没有可用正文' };
  let state, signedIn = false, interview = false, offline = false, busy = false, initialized = false;
  let generation = 0, sequence = 0, timer;
  const size = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KiB' :
    Number((bytes / 1048576).toFixed(2)) + ' MiB';
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function action(label, disabled, callback) {
    const b = element('button', 'button secondary', label);
    b.type = 'button';
    b.disabled = disabled;
    b.onclick = () => run(callback);
    return b;
  }
  function info(name, text, failed = false) {
    const node = element('div', 'kb-info');
    node.append(element('strong', '', name), element('small', failed ? 'kb-error' : '', text));
    return node;
  }
  function clearServerDocuments() {
    generation++;
    sequence++;
    clearTimeout(timer);
    state = undefined;
    busy = false;
    $('kb-upload-progress').hidden = true;
    for (const id of ['kb-notice','kb-progress-label','kb-batch-quota','kb-formats','kb-capacity','kb-server-status','kb-home-status']) $(id).textContent = '';
    $('kb-server-documents').replaceChildren();
    $('kb-update').hidden = true;
    $('kb-update-list').replaceChildren();
    $('kb-update-actions').replaceChildren();
    $('kb-update-title').textContent = '';
    $('kb-batch-draft').replaceChildren();
    $('kb-meter').value = 0;
    for (const control of switches()) { control.checked = false; control.disabled = true; }
    $('kb-server-upload').disabled = $('kb-batch-submit').disabled = true;
  }
  function setSession(active, interviewing, unavailable) {
    signedIn = active;
    interview = interviewing;
    offline = unavailable;
    render();
  }
  function render() {
    const disabled = busy || offline || !signedIn || !state;
    const frozen = interview || state?.interview_active;
    const batch = state?.current_batch;
    const failed = batch?.status === 'failed';
    const building = Boolean(batch && !failed);
    const locked = disabled || frozen || building || Boolean(state?.draft.submission);
    for (const control of switches()) {
      control.checked = Boolean(state?.enabled);
      control.disabled = disabled || (!state?.ready && !state?.enabled);
    }
    $('kb-server-refresh').disabled = busy || offline;
    $('kb-server-upload').disabled = locked;
    if (!state) return;
    const { documents, draft, limits, used_bytes: used, remaining_today: remaining } = state;
    const status = state.ready ? (state.enabled ? '已开启，下一题将参考已发布资料' : '资料已就绪，可手动开启') :
      building ? '整批更新中，暂时不能开启知识库' :
      state.blocked_reason === 'no_published_documents' ? '当前没有可用的已发布索引' : '请先添加文件并确认提交';
    $('kb-server-status').textContent = status + (frozen ? '。面试期间可查看文档状态和切换知识库，草稿已冻结。' : '');
    $('kb-home-enabled').title = status;
    $('kb-home-status').textContent = status;
    $('kb-home-status').hidden = Boolean(state.ready);
    $('kb-capacity').textContent = documents.length + ' / ' + limits.max_documents + ' 份文档　' + size(used) + ' / ' + size(limits.max_total_bytes);
    $('kb-meter').max = limits.max_total_bytes;
    $('kb-meter').value = used;
    $('kb-formats').textContent = limits.formats.join(' · ').toUpperCase() + '　单文件上限 ' + size(limits.max_file_bytes) +
      '　暂存上限 ' + limits.max_staged_files + ' 份、' + size(limits.max_staged_bytes) + '　每批最多 ' + limits.max_operations + ' 项';
    $('kb-batch-quota').textContent = '今日还可提交 ' + remaining + ' / ' + limits.daily_batches + ' 次（北京时间）';
    const list = $('kb-server-documents');
    list.replaceChildren();
    if (!documents.length) list.append(element('li', 'field-note', '暂无已发布文档。'));
    for (const doc of documents) {
      const row = element('li');
      const inDraft = draft.items.some(i => i.document_id === doc.document_id);
      row.append(info(doc.filename, size(doc.size_bytes) + ' · 已发布'),
        action('替换', locked || inDraft, () => add(doc.document_id)),
        action('删除', locked || inDraft, () => api.stageKnowledgeDeletion(doc.document_id, doc.filename)));
      list.append(row);
    }
    const updates = $('kb-update-list');
    const actions = $('kb-update-actions');
    updates.replaceChildren();
    actions.replaceChildren();
    $('kb-update').hidden = !batch;
    $('kb-update-title').textContent = !batch ? '' : failed ? '更新失败，正式文档未变' : '正在更新';
    if (batch) {
      for (const item of batch.operations) {
        const row = element('li');
        const kind = { add: '新增', replace: '替换', delete: '删除' }[item.op];
        let stage = stages[item.stage] || item.stage;
        if (failed && item.stage === 'prepared') stage = '已准备，未发布';
        if (failed && item.op === 'delete') stage = '未删除';
        if (item.error_code) stage += ' · ' + (causes[item.error_code] || item.error_code);
        row.append(info(kind + ' · ' + item.filename, stage, item.stage === 'failed'));
        updates.append(row);
      }
      if (failed) {
        const handle = async name => {
          await api.resolveKnowledgeFailure(name, batch.batch_id, batch.retry_count);
          return name === 'retry' ? '已整批重试。请在更新结束后手动开启。' : '已放弃本次更新，正式文档未变。';
        };
        actions.append(element('p', 'field-note', '已重试 ' + batch.retry_count + ' / ' + limits.max_retries +
          ' 次。重试不扣提交次数。提交新修改会放弃本次失败任务。'),
          action('整批重试', locked || batch.retry_count >= limits.max_retries, () => handle('retry')),
          action('放弃本次更新', locked, () => handle('cancel')));
      }
    }
    const pending = $('kb-batch-draft');
    pending.replaceChildren();
    for (const item of draft.items) {
      const row = element('li');
      row.append(info(item.filename, { add: '待新增', replace: '待替换', delete: '待删除' }[item.op]),
        action('撤回', locked, () => api.withdrawKnowledgeChange(item.stage_id || item.document_id)));
      pending.append(row);
    }
    const submit = $('kb-batch-submit');
    submit.disabled = disabled || !draft.items.length || (!draft.submission && (frozen || building || !remaining));
    submit.textContent = draft.submission ? '确认提交结果' : '确认提交修改（' + draft.items.length + ' 项）';
    if (!remaining && !draft.submission) submit.textContent = '今日提交次数已用完';
  }
  async function refreshServerDocuments() {
    const request = ++sequence;
    clearTimeout(timer);
    try {
      const view = await api.listServerKnowledge();
      if (request !== sequence) return;
      if (state?.current_batch && state.current_batch.status !== 'failed' && !view.current_batch) {
        $('kb-notice').textContent = view.ready ? '整批更新已生效，请手动开启知识库。' : '更新已结束，请查看正式文档。';
      }
      state = view;
      render();
      if (view.current_batch && view.current_batch.status !== 'failed') {
        timer = setTimeout(refreshServerDocuments, 2500);
      }
    } catch (error) {
      if (request !== sequence) return;
      $('kb-notice').textContent = error.message;
      $('kb-server-status').textContent = '状态获取失败，当前列表可能已过期，请刷新。';
      $('kb-home-status').hidden = false;
      $('kb-home-status').textContent = '知识库状态获取失败，请在知识库页刷新';
    }
  }
  async function run(work) {
    if (busy) return;
    const owner = generation;
    busy = true;
    sequence++;
    clearTimeout(timer);
    $('kb-notice').textContent = '';
    let message;
    try {
      render();
      message = await work();
    }
    catch (error) { message = error.message; }
    finally {
      if (owner === generation) {
        busy = false;
        $('kb-upload-progress').hidden = true;
        if (typeof message === 'string') $('kb-notice').textContent = message;
        render();
        await refreshServerDocuments();
      }
    }
  }
  async function add(id) {
    const errors = await api.uploadServerKnowledge(id);
    return errors.join('\n');
  }
  function init() {
    if (!initialized) {
      initialized = true;
      api.onKnowledgeProgress(({ filename, percent }) => {
        $('kb-upload-progress').hidden = false;
        $('kb-progress-label').textContent = filename + ' · ' + (percent === 100 ? '已暂存 100%' : '上传中 ' + percent + '%');
        $('kb-progress').value = percent;
      });
      for (const control of switches()) control.onchange = () => {
        const requested = control.checked;
        const current = state;
        void run(async () => { current.enabled = await api.toggleServerKnowledge(requested); });
      };
      $('kb-server-upload').onclick = () => run(() => add());
      $('kb-server-refresh').onclick = () => run(() => {});
      $('kb-batch-submit').onclick = () => run(async () => {
        const current = state;
        await api.submitKnowledgeBatch();
        current.enabled = false;
        return '提交成功。知识库已关闭，资料就绪后请手动开启。';
      });
    }
    void refreshServerDocuments();
  }
  function showSources(article, event) {
    if (!event.enabled) return;
    const details = element('details', 'answer-sources');
    const label = { no_evidence: '未命中相关资料，已使用通用回答', knowledge_changed: '资料已变更，请重新开启知识库',
      knowledge_not_ready: '知识库尚未就绪，已使用通用回答' };
    if (['knowledge_changed','knowledge_not_ready'].includes(event.reason)) void refreshServerDocuments();
    details.append(element('summary', '', event.sources.length ? '本题参考了 ' + event.sources.length + ' 个候选片段' :
      label[event.reason] || '检索暂不可用，已使用通用回答'));
    for (const source of event.sources) {
      const item = element('div', 'knowledge-reference');
      item.append(element('p', 'reference-title', '[' + source.citation + '] ' + source.title),
        element('blockquote', '', source.text));
      details.append(item);
    }
    article.querySelector('.answer-body').before(details);
  }
  window.KnowledgeUI = { init, showSources, refreshServerDocuments, clearServerDocuments, setSession };
})();
