'use strict';

const BaseProvider = require('./base');

/**
 * 火山方舟 VolcArk（豆包大模型）
 * 使用 OpenAI 兼容接口: https://ark.cn-beijing.volces.com/api/v3
 * 注意：VolcArk 使用 endpoint-id 代替 model 名称
 */
class VolcArkProvider extends BaseProvider {
  constructor(config) {
    super('volcark', config);
    this.baseUrl = config.baseUrl;
    this.endpointId = config.endpointId;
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
      model: this.endpointId,
      messages,
      stream,
    });

    const url = `${this.baseUrl}/chat/completions`;

    const response = await fetch(url, {
      method: 'POST',
      headers: this.headers(),
      body,
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`VolcArk API error (${response.status}): ${err}`);
    }

    if (!stream) {
      const data = await response.json();
      return data.choices?.[0]?.message?.content || '';
    }

    // 流式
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
            // skip
          }
        }
      }
    }

    return fullContent;
  }
}

module.exports = VolcArkProvider;
