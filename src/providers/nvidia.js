'use strict';

const BaseProvider = require('./base');

/**
 * NVIDIA NIM API
 * 使用 OpenAI 兼容接口: https://integrate.api.nvidia.com/v1
 * 模型列表: https://integrate.api.nvidia.com/v1/models
 */
class NvidiaProvider extends BaseProvider {
  constructor(config) {
    super('nvidia', config);
    this.baseUrl = config.baseUrl;
    this.model = config.model;
  }

  headers() {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${this.config.apiKey}`,
    };
  }

  async chat(messages, options = {}) {
    const { stream = true, onChunk, onDone } = options;

    const body = JSON.stringify({
      model: this.model,
      messages,
      stream,
    });

    const url = `${this.baseUrl}/chat/completions`;

    if (!stream) {
      const response = await fetch(url, {
        method: 'POST',
        headers: this.headers(),
        body,
      });

      if (!response.ok) {
        const err = await response.text();
        throw new Error(`NVIDIA API error (${response.status}): ${err}`);
      }

      const data = await response.json();
      return data.choices?.[0]?.message?.content || '';
    }

    // 流式
    const response = await fetch(url, {
      method: 'POST',
      headers: this.headers(),
      body,
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`NVIDIA API error (${response.status}): ${err}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'data: [DONE]') {
          if (trimmed === 'data: [DONE]' && onDone) onDone();
          continue;
        }
        if (trimmed.startsWith('data: ')) {
          try {
            const json = JSON.parse(trimmed.slice(6));
            const content = json.choices?.[0]?.delta?.content || '';
            if (content) {
              fullContent += content;
              if (onChunk) onChunk(content);
            }
            if (json.choices?.[0]?.finish_reason && onDone) {
              onDone();
            }
          } catch {
            // 跳过解析失败的行
          }
        }
      }
    }

    return fullContent;
  }
}

module.exports = NvidiaProvider;
