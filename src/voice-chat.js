'use strict';

const { getProvider, getAsrProvider } = require('./providers/index');
const config = require('./config');

const TTS_ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';
const TTS_TEXT_LIMIT = 600;

async function synthesizeSpeech(text) {
  const cfg = config.vendors.dashscope;
  const clipped = String(text || '').trim();
  if (!cfg?.apiKey || !clipped) return null;

  const response = await fetch(TTS_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: cfg.ttsModel || 'qwen3-tts-flash',
      input: {
        text: clipped.slice(0, TTS_TEXT_LIMIT),
        voice: cfg.ttsVoice || 'Cherry',
        language_type: cfg.ttsLanguage || 'Chinese',
      },
    }),
  });

  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`TTS error (${response.status}): ${raw}`);
  }

  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`TTS 返回非 JSON: ${raw.slice(0, 300)}`);
  }

  const audio = json.output?.audio || {};
  if (audio.data) {
    return { mimeType: 'audio/wav', base64: audio.data };
  }
  if (audio.url) {
    const fileRes = await fetch(audio.url);
    if (!fileRes.ok) {
      throw new Error(`下载 TTS 音频失败 (${fileRes.status})`);
    }
    const buf = Buffer.from(await fileRes.arrayBuffer());
    return { mimeType: 'audio/wav', base64: buf.toString('base64') };
  }
  return null;
}

/**
 * 语音聊天：识别 → LLM → 可选 TTS
 */
async function runVoiceChat({
  buffer,
  mimeType,
  audioUrl,
  language,
  vendor,
  asrVendor,
  history = [],
  tts = true,
  onTranscript,
  onChunk,
} = {}) {
  if (!buffer?.length && !audioUrl) {
    throw new Error('缺少音频');
  }

  const chatVendor = vendor || 'dashscope';
  const asr = getAsrProvider(asrVendor, config.vendors);
  const chat = getProvider(chatVendor, config.vendors);

  const transcribed = await asr.transcribe({ buffer, mimeType, audioUrl, language });
  const transcript = String(transcribed.text || '').trim();
  if (!transcript) {
    const err = new Error('未识别到语音内容');
    err.code = 'NO_SPEECH';
    throw err;
  }

  const prior = Array.isArray(history) ? history.slice() : [];

  if (onTranscript) {
    onTranscript({
      text: transcript,
      language: transcribed.language,
      asrVendor: asr.name,
      asrModel: transcribed.model,
    });
  }

  const messages = [
    ...prior,
    { role: 'user', content: transcript },
  ];

  let fullContent = '';
  await chat.chat(messages, {
    stream: true,
    onChunk(chunk) {
      fullContent += chunk;
      if (onChunk) onChunk(chunk);
    },
  });

  let audio = null;
  if (tts && fullContent) {
    try {
      audio = await synthesizeSpeech(fullContent);
    } catch (err) {
      console.error('[TTS]', err.message);
    }
  }

  return {
    transcript,
    content: fullContent,
    vendor: chat.name,
    asrVendor: asr.name,
    language: transcribed.language || null,
    audio,
  };
}

/**
 * 已有识别文本时：聊天 + 可选 TTS（供实时音频流在识别结束后调用）
 */
async function runVoiceReply({
  transcript,
  vendor,
  history = [],
  tts = true,
  onChunk,
} = {}) {
  const text = String(transcript || '').trim();
  if (!text) {
    const err = new Error('未识别到语音内容');
    err.code = 'NO_SPEECH';
    throw err;
  }

  const chat = getProvider(vendor || 'dashscope', config.vendors);
  const messages = [
    ...(Array.isArray(history) ? history.slice() : []),
    { role: 'user', content: text },
  ];

  let fullContent = '';
  await chat.chat(messages, {
    stream: true,
    onChunk(chunk) {
      fullContent += chunk;
      if (onChunk) onChunk(chunk);
    },
  });

  let audio = null;
  if (tts && fullContent) {
    try {
      audio = await synthesizeSpeech(fullContent);
    } catch (err) {
      console.error('[TTS]', err.message);
    }
  }

  return {
    transcript: text,
    content: fullContent,
    vendor: chat.name,
    audio,
  };
}

module.exports = { runVoiceChat, runVoiceReply, synthesizeSpeech };
