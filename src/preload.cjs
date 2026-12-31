const { contextBridge, ipcRenderer } = require('electron');
ipcRenderer.on('dev:reload-styles', () => {
  for (const sheet of document.querySelectorAll('link[rel="stylesheet"]')) {
    const url = new URL(sheet.href);
    url.searchParams.set('revision', Date.now());
    sheet.href = url.href;
  }
});

async function invokeLocal(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
  }
}
contextBridge.exposeInMainWorld('workbench', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  configureCloud: value => invokeLocal('cloud:configure', value),
  cancelInterviewLogin: () => invokeLocal('cloud:cancel-login'),
  listCodexModels: () => invokeLocal('cloud:codex-models'),
  warmCloud: () => ipcRenderer.invoke('cloud:warm'),
  installModel: source => invokeLocal('model:install', source),
  cancelModel: () => ipcRenderer.invoke('model:cancel'),
  onModelProgress: handler => ipcRenderer.on('model:progress', (_event, data) => handler(data)),
  analyze: input => invokeLocal('analysis:start', input),
  stopAnalysis: () => ipcRenderer.invoke('analysis:stop'),
  onAnalysis: handler => ipcRenderer.on('analysis:progress', (_event, data) => handler(data)),
  resetConversation: enabled => ipcRenderer.invoke('conversation:reset', enabled),
  listMaterials: () => ipcRenderer.invoke('materials:list'),
  importMaterials: () => invokeLocal('materials:import'),
  importFolder: () => invokeLocal('materials:folder'),
  prepareMaterials: (id, conversationId) => invokeLocal('materials:prepare', { id, conversationId }),
  saveMaterial: item => invokeLocal('materials:save', item),
  changeRole: input => invokeLocal('materials:role', input),
  removeMaterial: name => ipcRenderer.invoke('materials:remove', name),
  enableMaterials: (enabled, mode) => ipcRenderer.invoke('materials:enable', { enabled, mode }),
  setWindowPrivacy: enabled => ipcRenderer.invoke('window:privacy', enabled),
  saveAnswerSkill: value => ipcRenderer.invoke('skills:save', value),
  listServerKnowledge: () => ipcRenderer.invoke('server-knowledge:list'),
  stageKnowledgeDeletion: (documentId, filename) => ipcRenderer.invoke('server-knowledge:stage-delete', { documentId, filename }),
  withdrawKnowledgeChange: id => ipcRenderer.invoke('server-knowledge:withdraw', id),
  submitKnowledgeBatch: () => ipcRenderer.invoke('server-knowledge:submit'),
  toggleServerKnowledge: enabled => ipcRenderer.invoke('server-knowledge:toggle', enabled),
  uploadServerKnowledge: id => ipcRenderer.invoke('server-knowledge:upload', id),
  resolveKnowledgeFailure: (action, batchId, retryCount) => ipcRenderer.invoke('server-knowledge:resolve', { action, batchId, retryCount }),
  onKnowledgeProgress: handler => ipcRenderer.on('server-knowledge:progress', (_event, data) => handler(data)),
  restoreAccount: () => ipcRenderer.invoke('business:restore'),
  registerAccount: credentials => ipcRenderer.invoke('business:register', credentials),
  loginAccount: credentials => ipcRenderer.invoke('business:login', credentials),
  logoutAccount: () => ipcRenderer.invoke('business:logout'),
  refreshBalance: () => ipcRenderer.invoke('business:balance'),
  listLedger: offset => ipcRenderer.invoke('business:ledger', offset),
  getServiceStatus: () => ipcRenderer.invoke('service:status'),
  startInterview: options => ipcRenderer.invoke('business:start', options),
  endInterview: () => ipcRenderer.invoke('business:end'),
  listInterviewRecords: () => ipcRenderer.invoke('records:list'),
  getInterviewRecord: id => ipcRenderer.invoke('records:get', id),
  onRecordWarning: callback => { ipcRenderer.on('records:warning', (_event, message) => callback(message)); },
  getInterviewAudio: (id, questionId) => ipcRenderer.invoke('records:audio', { id, questionId }),
  saveInterviewAudio: (id, questionId) => ipcRenderer.invoke('records:save-audio', { id, questionId }),
  exportInterviewRecord: id => ipcRenderer.invoke('records:export', id),
  exportDialogue: id => invokeLocal('records:export-dialogue', id),
  removeInterviewRecord: id => ipcRenderer.invoke('records:remove', id),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: callback => ipcRenderer.on('update:status', (_event, value) => callback(value)),
  onBusinessState: callback => { const listener = (_event, value) => callback(value); ipcRenderer.on('business:state', listener); return () => ipcRenderer.removeListener('business:state', listener); },
  primeTranscription: pcm => ipcRenderer.invoke('audio:prime', pcm),
  prepareSmartTurn: () => ipcRenderer.invoke('smart-turn:prepare'),
  predictTurn: pcm => ipcRenderer.invoke('smart-turn:predict', pcm),
  transcribe: (pcm, options) => ipcRenderer.invoke('audio:transcribe', { pcm, ...options }),
  ask: (question, options) => ipcRenderer.invoke('answer:start', { question, ...options }),
  stopAnswer: id => ipcRenderer.invoke('answer:stop', id),
  onAnswer: callback => { const listener = (_event, value) => callback(value); ipcRenderer.on('answer:event', listener); return () => ipcRenderer.removeListener('answer:event', listener); },
});
