const path = require('node:path');
const { MODEL_DIRECTORY } = require('./local-asr.cjs');

// Run endpoint detection and transcription in independent native processes.
class AudioProcess {
  constructor(worker) {
    this.worker = worker;
    this.pending = new Map();
    this.nextId = 0;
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

  async request(data, signal) {
    if (this.error) throw new Error(this.error);
    const id = ++this.nextId;
    const task = Promise.withResolvers();
    this.pending.set(id, task);
    const abort = () => task.reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      this.worker.postMessage({ id, ...data });
      return await task.promise;
    } finally {
      this.pending.delete(id);
      signal?.removeEventListener('abort', abort);
    }
  }
}

class AsrProcess extends AudioProcess {
  constructor(utilityProcess, resources, modulesRoot) {
    const directory = path.join(resources, 'standalone-models', MODEL_DIRECTORY);
    const binding = path.join(modulesRoot, 'node_modules', 'sherpa-onnx-node');
    super(utilityProcess.fork(path.join(__dirname, 'asr-worker.cjs'), [directory, binding], {
      serviceName: 'InterviewMate · Qwen3-ASR',
    }));
  }

  prime(pcm, hotwords) {
    if (this.pending.size) return;
    const controller = new AbortController();
    const task = this.transcribe(pcm, hotwords, controller.signal);
    // Keep a failure for the final segment, even if it occurs before the pause is confirmed.
    this.preview = { pcm, hotwords, controller, result: task.then(value => ({ value }), error => ({ error })) };
  }

  discardPreview() {
    this.preview?.controller.abort();
    this.preview = undefined;
  }

  async transcribe(pcm, hotwords, signal, usePreview = false) {
    await this.ready;
    signal.throwIfAborted();
    if (usePreview && this.preview) {
      const preview = this.preview;
      this.preview = undefined;
      if (preview.hotwords === hotwords && Buffer.from(preview.pcm).equals(Buffer.from(pcm))) {
        const { value, error } = await preview.result;
        signal.throwIfAborted();
        if (error) throw error;
        return value;
      }
    }
    return this.request({ pcm, hotwords }, signal);
  }
}

class SmartTurnProcess extends AudioProcess {
  constructor(utilityProcess, file, modulesRoot) {
    super(utilityProcess.fork(path.join(__dirname, 'smart-turn-worker.cjs'), [file, modulesRoot], {
      serviceName: 'InterviewMate · Smart Turn',
    }));
  }
}

module.exports = { AsrProcess, SmartTurnProcess };
