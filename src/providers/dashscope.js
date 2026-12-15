'use strict';

const BaseProvider = require('./base');

/**
 * 阿里云百炼 DashScope（通义千问）
 * 使用 OpenAI 兼容接口: https://dashscope.aliyuncs.com/compatible-mode/v1
 */
class DashScopeProvider extends BaseProvider {
  constructor(config) {
    super('dashscope', config);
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
        throw new Error(`DashScope API error (${response.status}): ${err}`);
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
      throw new Error(`DashScope API error (${response.status}): ${err}`);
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

  get supportsAsr() {
    return true;
  }

  async transcribe({ buffer, mimeType, audioUrl, language } = {}) {
    const data = audioUrl
      ? audioUrl
      : `data:${mimeType || 'audio/wav'};base64,${buffer.toString('base64')}`;

    const body = {
      model: this.config.asrModel || 'qwen3-asr-flash',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: { data },
            },
          ],
        },
      ],
      stream: false,
    };

    if (language) {
      body.asr_options = { language };
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`DashScope ASR error (${response.status}): ${text}`);
    }

    let dataJson;
    try {
      dataJson = JSON.parse(text);
    } catch {
      throw new Error(`DashScope ASR 返回非 JSON: ${text.slice(0, 300)}`);
    }

    const message = dataJson.choices?.[0]?.message || {};
    const content = message.content;
    const recognized = Array.isArray(content)
      ? content.map((part) => part.text || part).join('')
      : content || '';
    const annotation = Array.isArray(message.annotations) ? message.annotations[0] : null;

    return {
      text: String(recognized || '').trim(),
      language: annotation?.language || language || undefined,
      model: this.config.asrModel || 'qwen3-asr-flash',
    };
  }
}

module.exports = DashScopeProvider;
