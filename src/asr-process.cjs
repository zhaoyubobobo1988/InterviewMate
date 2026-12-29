const path = require('node:path');
const { MODEL_DIRECTORY } = require('./local-asr.cjs');

class AsrProcess {
  constructor(utilityProcess, resources, modulesRoot) {
    const directory = path.join(resources, 'standalone-models', MODEL_DIRECTORY);
    const binding = path.join(modulesRoot, 'node_modules', 'sherpa-onnx-node');
    this.pending = new Map();
    this.nextId = 0;
    this.worker = utilityProcess.fork(path.join(__dirname, 'asr-worker.cjs'), [directory, binding], {
      serviceName: 'InterviewMate · Qwen3-ASR',
    });
    const startup = Promise.withResolvers();
    this.ready = startup.promise;
    this.worker.on('message', ({ id, result, error }) => {
      if (id === undefined) {
        this.error = error;
        startup.resolve();
        return;
      }
      const task = this.pending.get(id);
      if (!task) return;
      this.pending.delete(id);
      if (error) task.reject(new Error(error));
      else task.resolve(result);
    });
    this.worker.once('exit', () => {
      this.error ||= '本机语音进程已退出，请重新启动客户端';
      startup.resolve();
      for (const task of this.pending.values()) task.reject(new Error(this.error));
      this.pending.clear();
    });
  }

  async transcribe(pcm, hotwords, signal) {
    await this.ready;
    signal.throwIfAborted();
    if (this.error) throw new Error(this.error);
    const id = ++this.nextId;
    const task = Promise.withResolvers();
    this.pending.set(id, task);
    const abort = () => task.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      this.worker.postMessage({ id, pcm, hotwords });
      return await task.promise;
    } finally {
      this.pending.delete(id);
      signal.removeEventListener('abort', abort);
    }
  }
}

module.exports = { AsrProcess };
