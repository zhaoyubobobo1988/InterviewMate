class SpeechSegmenter {
  constructor(options, onSegment) { this.options = options; this.onSegment = onSegment; this.preRoll = []; this.frames = []; this.voiced = 0; this.silence = 0; this.longAudioMode = false; }
  setLongAudioMode(enabled) {
    if (this.longAudioMode === enabled) return;
    this.longAudioMode = enabled;
    if (!enabled) this.flush();
  }
  push(pcm, rms) {
    const speech = rms >= this.options.threshold;
    if (!this.longAudioMode && !this.frames.length && !speech) { this.preRoll.push(pcm); if (this.preRoll.length > 2) this.preRoll.shift(); return; }
    if (!this.frames.length) { this.frames = this.preRoll; this.preRoll = []; }
    this.frames.push(pcm);
    if (speech) { this.voiced++; this.silence = 0; } else this.silence += 100;
    if (!this.longAudioMode && (this.silence >= this.options.silenceMs || this.frames.length >= 280)) this.flush();
  }
  flush() {
    if (this.frames.length && this.voiced >= 2) {
      const result = new Int16Array(this.frames.length * 1600);
      this.frames.forEach((frame, index) => result.set(frame, index * 1600));
      this.onSegment(result.buffer);
    }
    this.frames = []; this.voiced = 0; this.silence = 0; this.preRoll = [];
  }
}

class AudioCapture {
  constructor(options, onFrame, onSegment, onEnd) {
    this.options = options; this.onFrame = onFrame; this.onSegment = onSegment; this.onEnd = onEnd;
    this.segmenter = new SpeechSegmenter(options, onSegment);
    this.recording = true;
  }
  async prepare() {
    this.context = new AudioContext({ sampleRate: 16000 });
    if (this.context.sampleRate !== 16000) throw new Error('当前设备无法建立 16 kHz 音频上下文');
    await this.context.audioWorklet.addModule('workbench://app/pcm-worklet.js');
    this.worklet = new AudioWorkletNode(this.context, 'pcm-16k');
    this.worklet.port.onmessage = ({ data }) => {
      if (this.stopping) return;
      if (this.recording) this.segmenter.push(new Int16Array(data.pcm), data.rms);
      this.onFrame(data.rms, data.pcm.byteLength);
      if (this.segmenter.longAudioMode && this.segmenter.frames.length >= 3000) this.onEnd('long-audio-limit');
    };
    const mute = this.context.createGain(); mute.gain.value = 0;
    this.worklet.connect(mute).connect(this.context.destination);
    await this.context.resume();
  }
  async start(source, deviceId) {
    try {
      this.stream = source === 'system'
        ? await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
        : await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1, sampleRate: 16000, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          },
          video: false,
        });
      if (!this.stream.getAudioTracks().length) throw new Error('未取得音频轨道，请检查音源或系统权限');
      await this.prepare();
      this.context.createMediaStreamSource(new MediaStream(this.stream.getAudioTracks())).connect(this.worklet);
      this.stream.getAudioTracks()[0].onended = () => { if (!this.stopping) this.onEnd(); };
    } catch (error) { await this.stop(); throw error; }
  }
  async selfTest() {
    try {
      await this.prepare();
      const buffer = this.context.createBuffer(1, 48000, 16000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < channel.length; i++) {
        const seconds = i / 16000;
        if ((seconds >= 0.2 && seconds < 1) || (seconds >= 1.8 && seconds < 2.5)) channel[i] = 0.12 * Math.sin(2 * Math.PI * 440 * seconds);
      }
      this.generator = this.context.createBufferSource(); this.generator.buffer = buffer;
      this.generator.connect(this.worklet);
      this.generator.onended = () => { if (!this.stopping) this.endTimer = setTimeout(() => this.onEnd(), 120); };
      this.generator.start();
    } catch (error) { await this.stop(); throw error; }
  }
  async stop({ flush = true } = {}) {
    this.stopping = true; clearTimeout(this.endTimer);
    if (flush) this.segmenter.flush();
    if (this.generator) { this.generator.onended = null; this.generator.stop(); }
    this.stream?.getTracks().forEach(track => track.stop());
    this.worklet?.disconnect();
    if (this.context && this.context.state !== 'closed') await this.context.close();
  }
}
window.SpeechSegmenter = SpeechSegmenter;
window.AudioCapture = AudioCapture;
