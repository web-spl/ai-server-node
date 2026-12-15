'use strict';

const { randomUUID } = require('crypto');
const WebSocket = require('ws');

const DEFAULT_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
const DEFAULT_MODEL = 'paraformer-realtime-v2';

function pcm16ToWav(pcm, sampleRate = 16000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

class DashScopeAsrStream {
  constructor({
    apiKey,
    model = DEFAULT_MODEL,
    url = DEFAULT_WS_URL,
    language,
    onPartial,
    onError,
  } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.url = url;
    this.language = language;
    this.onPartial = onPartial;
    this.onError = onError;
    this.taskId = randomUUID();
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.pending = [];
    this.pcmChunks = [];
    this.finalParts = [];
    this.partialTail = '';
    this._startWaiters = [];
    this._finishWaiters = [];
  }

  getCollectedWav() {
    if (!this.pcmChunks.length) return null;
    return pcm16ToWav(Buffer.concat(this.pcmChunks), 16000);
  }

  getTranscript() {
    const head = this.finalParts.filter(Boolean).join('');
    return `${head}${this.partialTail || ''}`.trim();
  }

  start() {
    if (!this.apiKey) {
      return Promise.reject(new Error('未配置 DashScope API Key，无法实时识别'));
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('实时识别连接超时'));
        this.close();
      }, 12000);

      this.ws = new WebSocket(this.url, {
        headers: {
          Authorization: `bearer ${this.apiKey}`,
        },
      });

      this.ws.on('open', () => {
        const parameters = {
          format: 'pcm',
          sample_rate: 16000,
        };
        if (this.language) {
          parameters.language_hints = [this.language];
        }
        this.ws.send(JSON.stringify({
          header: {
            action: 'run-task',
            task_id: this.taskId,
            streaming: 'duplex',
          },
          payload: {
            task_group: 'audio',
            task: 'asr',
            function: 'recognition',
            model: this.model,
            parameters,
            input: {},
          },
        }));
      });

      this.ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const event = msg.header?.event;
        if (event === 'task-started') {
          this.ready = true;
          for (const chunk of this.pending) {
            if (this.ws.readyState === WebSocket.OPEN) this.ws.send(chunk);
          }
          this.pending = [];
          clearTimeout(timer);
          resolve();
        } else if (event === 'result-generated') {
          const sentence = msg.payload?.output?.sentence || {};
          const text = String(sentence.text || '');
          if (sentence.end_time != null && sentence.end_time !== '') {
            if (text) this.finalParts.push(text);
            this.partialTail = '';
          } else {
            this.partialTail = text;
          }
          if (this.onPartial) this.onPartial(this.getTranscript());
        } else if (event === 'task-finished') {
          this._resolveFinish();
        } else if (event === 'task-failed') {
          const errMsg = msg.header?.error_message || msg.payload?.message || '实时识别失败';
          const err = new Error(errMsg);
          if (this.onError) this.onError(err);
          clearTimeout(timer);
          reject(err);
          this._rejectFinish(err);
          this.close();
        }
      });

      this.ws.on('error', (err) => {
        clearTimeout(timer);
        const wrapped = new Error(`实时识别连接错误: ${err.message}`);
        if (this.onError) this.onError(wrapped);
        reject(wrapped);
        this._rejectFinish(wrapped);
      });

      this.ws.on('close', () => {
        this.ready = false;
        this._resolveFinish();
      });
    });
  }

  sendPcm(buffer) {
    if (!buffer || !buffer.length) return;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    this.pcmChunks.push(buf);
    if (this.closed) return;
    if (this.ready && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(buf);
    } else {
      this.pending.push(buf);
    }
  }

  finish() {
    if (this.closed && !this._finishPromise) {
      return Promise.resolve(this.getTranscript());
    }
    if (this._finishPromise) return this._finishPromise;

    this._finishPromise = new Promise((resolve, reject) => {
      this._finishWaiters.push({ resolve, reject });
      const timer = setTimeout(() => {
        resolve(this.getTranscript());
        this.close();
      }, 8000);
      this._finishTimer = timer;

      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          header: {
            action: 'finish-task',
            task_id: this.taskId,
            streaming: 'duplex',
          },
          payload: { input: {} },
        }));
      } else {
        clearTimeout(timer);
        resolve(this.getTranscript());
      }
    });

    return this._finishPromise;
  }

  _resolveFinish() {
    if (this._finishTimer) clearTimeout(this._finishTimer);
    const text = this.getTranscript();
    const waiters = this._finishWaiters.splice(0);
    waiters.forEach((w) => w.resolve(text));
    this.close();
  }

  _rejectFinish(err) {
    if (this._finishTimer) clearTimeout(this._finishTimer);
    const waiters = this._finishWaiters.splice(0);
    waiters.forEach((w) => w.reject(err));
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      try { this.ws.close(); } catch { /* ignore */ }
    }
  }
}

module.exports = { DashScopeAsrStream, pcm16ToWav };
