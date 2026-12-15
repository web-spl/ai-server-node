'use strict';

require('dotenv').config();

const config = {
  port: parseInt(process.env.PORT, 10) || 8080,
  vendors: {
    dashscope: {
      apiKey: process.env.DASHSCOPE_API_KEY || '',
      model: process.env.DASHSCOPE_MODEL || 'qwen-plus',
      asrModel: process.env.DASHSCOPE_ASR_MODEL || 'qwen3-asr-flash',
      asrStreamModel: process.env.DASHSCOPE_ASR_STREAM_MODEL || 'paraformer-realtime-v2',
      asrWsUrl: process.env.DASHSCOPE_ASR_WS_URL || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
      ttsModel: process.env.DASHSCOPE_TTS_MODEL || 'qwen3-tts-flash',
      ttsVoice: process.env.DASHSCOPE_TTS_VOICE || 'Cherry',
      ttsLanguage: process.env.DASHSCOPE_TTS_LANGUAGE || 'Chinese',
      // DashScope uses OpenAI-compatible API format
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    },
    gemini: {
      apiKey: process.env.GEMINI_API_KEY || '',
      model: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    },
    deepseek: {
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
    },
    volcark: {
      apiKey: process.env.VOLC_ARK_API_KEY || '',
      endpointId: process.env.VOLC_ARK_ENDPOINT_ID || 'doubao-seed-2-0-mini-260215',
      // VolcArk uses OpenAI-compatible API
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    },
    nvidia: {
      apiKey: process.env.NVIDIA_API_KEY || '',
      model: process.env.NVIDIA_MODEL || 'nvidia/llama-3.3-nemotron-super-49b-v1',
      // NVIDIA NIM uses OpenAI-compatible API
      baseUrl: 'https://integrate.api.nvidia.com/v1',
    },
  },
};

module.exports = config;
