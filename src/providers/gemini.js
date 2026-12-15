'use strict';

const BaseProvider = require('./base');

/**
 * Google Gemini
 * 使用 Gemini API: https://generativelanguage.googleapis.com/v1beta
 */
class GeminiProvider extends BaseProvider {
  constructor(config) {
    super('gemini', config);
    this.baseUrl = config.baseUrl;
    this.model = config.model;
  }

  /**
   * 将 OpenAI 格式的 messages 转为 Gemini 格式
   */
  _toGeminiMessages(messages) {
    const contents = [];
    let systemInstruction = null;

    for (const msg of messages) {
      if (msg.role === 'system') {
        systemInstruction = { parts: [{ text: msg.content }] };
      } else {
        const role = msg.role === 'assistant' ? 'model' : 'user';
        contents.push({
          role,
          parts: [{ text: msg.content }],
        });
      }
    }

    const result = { contents };
    if (systemInstruction) {
      result.system_instruction = systemInstruction;
    }
    return result;
  }

  async chat(messages, options = {}) {
    const { stream = true, onChunk, onDone } = options;
    const geminiBody = this._toGeminiMessages(messages);

    const url = `${this.baseUrl}/models/${this.model}:streamGenerateContent?alt=sse&key=${this.config.apiKey}`;
    const nonStreamUrl = `${this.baseUrl}/models/${this.model}:generateContent?key=${this.config.apiKey}`;

    if (!stream) {
      const response = await fetch(nonStreamUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(geminiBody),
      });

      if (!response.ok) {
        const err = await response.text();
        throw new Error(`Gemini API error (${response.status}): ${err}`);
      }

      const data = await response.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    // 流式
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(geminiBody),
    });

    if (!response.ok) {
      const err = await response.text();
      throw new Error(`Gemini API error (${response.status}): ${err}`);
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
        if (!trimmed) continue;

        if (trimmed.startsWith('data: ')) {
          try {
            const json = JSON.parse(trimmed.slice(6));
            const text = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
            if (text) {
              fullContent += text;
              if (onChunk) onChunk(text);
            }
            if (json.candidates?.[0]?.finishReason && onDone) {
              onDone();
            }
          } catch {
            // skip
          }
        }
      }
    }

    if (onDone) onDone();
    return fullContent;
  }

  get supportsAsr() {
    return true;
  }

  async transcribe({ buffer, mimeType, audioUrl, language } = {}) {
    let audioBuffer = buffer;
    let audioMime = mimeType || 'audio/wav';

    if (!audioBuffer && audioUrl) {
      const fileRes = await fetch(audioUrl);
      if (!fileRes.ok) {
        throw new Error(`下载音频失败 (${fileRes.status})`);
      }
      audioBuffer = Buffer.from(await fileRes.arrayBuffer());
      audioMime = mimeType || fileRes.headers.get('content-type') || audioMime;
    }

    if (!audioBuffer || !audioBuffer.length) {
      throw new Error('缺少音频数据');
    }

    const prompt = language
      ? `请将这段语音转写成文字。语言：${language}。只输出识别文本，不要解释。`
      : '请将这段语音转写成文字。只输出识别文本，不要解释。';

    const url = `${this.baseUrl}/models/${this.model}:generateContent?key=${this.config.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                inline_data: {
                  mime_type: audioMime.split(';')[0].trim(),
                  data: audioBuffer.toString('base64'),
                },
              },
              { text: prompt },
            ],
          },
        ],
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Gemini ASR error (${response.status}): ${text}`);
    }

    let dataJson;
    try {
      dataJson = JSON.parse(text);
    } catch {
      throw new Error(`Gemini ASR 返回非 JSON: ${text.slice(0, 300)}`);
    }

    const parts = dataJson.candidates?.[0]?.content?.parts || [];
    const recognized = parts.map((part) => part.text || '').join('');

    return {
      text: String(recognized || '').trim(),
      language: language || undefined,
      model: this.model,
    };
  }
}

module.exports = GeminiProvider;
