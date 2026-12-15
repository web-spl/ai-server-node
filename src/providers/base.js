'use strict';

/**
 * 厂商 LLM 供应商基类
 * 所有供应商需实现 chat(messages, options) 方法
 */
class BaseProvider {
  constructor(name, config) {
    this.name = name;
    this.config = config;
  }

  /**
   * 发送聊天请求
   * @param {Array} messages - [{role, content}, ...]
   * @param {Object} options - { stream: boolean, onChunk: function, onDone: function }
   * @returns {Promise<string>} 完整响应文本（非流式时）
   */
  async chat(messages, options = {}) {
    throw new Error('chat() must be implemented by subclass');
  }

  /**
   * 是否支持语音识别（ASR）
   */
  get supportsAsr() {
    return false;
  }

  /**
   * 将音频转成文字
   * @param {Object} input
   * @param {Buffer} [input.buffer]
   * @param {string} [input.mimeType]
   * @param {string} [input.audioUrl]
   * @param {string} [input.language]
   * @returns {Promise<{ text: string, language?: string, model?: string }>}
   */
  async transcribe() {
    throw new Error(`供应商 "${this.name}" 不支持语音识别`);
  }

  /**
   * 构建请求头
   */
  headers() {
    return {
      'Content-Type': 'application/json',
    };
  }
}

module.exports = BaseProvider;
