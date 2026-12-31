const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { CodexAnswers, findCodex } = require('./codex-answers.cjs');

// A persistent app-server cannot set isolatedDynamicTools. Use a separate
// Codex home and a text-only copy of this binary's bundled model catalog.
function interviewCatalog(catalog) {
  for (const model of catalog.models) {
    model.shell_type = 'disabled';
    model.apply_patch_tool_type = null;
    model.experimental_supported_tools = [];
    model.supports_search_tool = false;
    model.node_repl_disabled = true;
    delete model.tool_mode;
    delete model.multi_agent_version;
    delete model.multi_agent_reasoning_effort;
  }
  return catalog;
}

async function launchInterview(cwd) {
  const exe = await findCodex();
  const home = path.dirname(cwd);
  const codexHome = path.join(home, 'codex');
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(codexHome, { recursive: true });
  // Never inherit an API key, plugin/agent session, auth override or another
  // project's tool configuration. Let Codex handle its own ChatGPT login.
  const env = { CODEX_HOME: codexHome, USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home };
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERNAME',
    'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const entries = await fs.readdir(codexHome);
  if (entries.some(name => /^(config\.toml|AGENTS(?:\.override)?\.md|hooks\.json)$/i.test(name))) {
    throw new Error('面试专用目录存在额外的 Codex 指令或配置，已停止连接。请检查 ' + codexHome);
  }
  const options = { cwd, env, windowsHide: true };
  const catalogFile = path.join(home, 'interview-models.json');
  let catalog;
  try {
    const { stdout } = await promisify(execFile)(exe, ['debug', 'models', '--bundled'],
      { ...options, maxBuffer: 16 * 1024 * 1024, timeout: 12000 });
    catalog = interviewCatalog(JSON.parse(stdout));
    await fs.writeFile(catalogFile, JSON.stringify(catalog));
  } catch (cause) {
    throw new Error('无法准备面试专用模型目录，请更新本机 Codex 并检查保存权限。', { cause });
  }
  const disabled = ['hooks', 'shell_tool', 'apps', 'memories', 'unified_exec', 'shell_snapshot',
    'multi_agent', 'multi_agent_v2', 'goals', 'view_image', 'image_generation', 'plugins', 'sleep_tool'];
  const child = spawn(exe, [
    'app-server', '--listen', 'stdio://', '--forced-login-method', 'chatgpt', '--strict-config',
    ...disabled.flatMap(name => ['--disable', name]),
    '-c', 'model_catalog_json=' + JSON.stringify(catalogFile),
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"',
  ], { ...options, stdio: ['pipe', 'pipe', 'ignore'] });
  child.interviewModels = new Set(catalog.models.map(m => m.slug));
  return child;
}

function interviewCodex(directory) {
  return new CodexAnswers(path.join(directory, 'interview-codex', 'work'), launchInterview);
}

module.exports = { interviewCodex, interviewCatalog, launchInterview };
