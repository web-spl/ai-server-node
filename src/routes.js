'use strict';

const express = require('express');
const { getProvider, getAsrProvider, getAvailableProviders } = require('./providers/index');
const { parseAudioRequest } = require('./parse-audio-body');
const { runVoiceChat } = require('./voice-chat');
const config = require('./config');

const asrRawParser = express.raw({
  type: (req) => {
    const ct = req.headers['content-type'] || '';
    return ct.includes('multipart/form-data')
      || ct.startsWith('audio/')
      || ct === 'application/octet-stream';
  },
  limit: '10mb',
});

/**
 * 注册所有 REST API 路由
 * @param {import('express').Express} app
 */
function registerRoutes(app) {
  // 获取可用供应商列表
  app.get('/api/vendors', (req, res, next) => {
    try {
      const vendors = getAvailableProviders(config.vendors);
      res.json({ vendors });
    } catch (err) {
      next(err);
    }
  });

  // 语音识别：客户端上传音频，服务端转给上游 ASR
  app.post('/api/asr', asrRawParser, async (req, res, next) => {
    try {
      const parsed = parseAudioRequest(req);
      if (!parsed.buffer?.length && !parsed.audioUrl) {
        return res.status(400).json({
          error: '缺少音频。请用 multipart 字段 file/audio、JSON 的 audio(base64) / audio_url，或直接上传 audio/* 原始字节',
        });
      }

      let provider;
      try {
        provider = getAsrProvider(parsed.vendor, config.vendors);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      const result = await provider.transcribe({
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        audioUrl: parsed.audioUrl,
        language: parsed.language,
      });

      res.json({
        text: result.text || '',
        vendor: provider.name,
        model: result.model,
        language: result.language || null,
      });
    } catch (err) {
      next(err);
    }
  });

  // 语音聊天：上传音频 → 识别 → LLM → 可选语音回复
  app.post('/api/llm/voice-chat', asrRawParser, async (req, res, next) => {
    try {
      const parsed = parseAudioRequest(req);
      if (!parsed.buffer?.length && !parsed.audioUrl) {
        return res.status(400).json({
          error: '缺少音频。请用 multipart 字段 file/audio、JSON 的 audio(base64) / audio_url，或直接上传 audio/* 原始字节',
        });
      }

      const stream = parsed.stream !== false;
      const tts = parsed.tts !== false;
      const vendor = parsed.vendor;
      if (!vendor) {
        return res.status(400).json({ error: '缺少 vendor 参数' });
      }

      if (!stream) {
        const result = await runVoiceChat({
          buffer: parsed.buffer,
          mimeType: parsed.mimeType,
          audioUrl: parsed.audioUrl,
          language: parsed.language,
          vendor,
          asrVendor: parsed.asrVendor,
          history: parsed.messages || [],
          tts,
        });
        res.json({
          transcript: result.transcript,
          content: result.content,
          vendor: result.vendor,
          asrVendor: result.asrVendor,
          language: result.language,
          audio: result.audio?.base64 || null,
          audioMime: result.audio?.mimeType || null,
        });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const result = await runVoiceChat({
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        audioUrl: parsed.audioUrl,
        language: parsed.language,
        vendor,
        asrVendor: parsed.asrVendor,
        history: parsed.messages || [],
        tts,
        onTranscript(info) {
          res.write(`event: transcript\ndata: ${JSON.stringify({ content: info.text })}\n\n`);
        },
        onChunk(chunk) {
          res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
        },
      });

      res.write(`event: done\ndata: ${JSON.stringify({
        content: result.content,
        audio: result.audio?.base64 || null,
        audioMime: result.audio?.mimeType || null,
      })}\n\n`);
      res.end();
    } catch (err) {
      if (res.headersSent) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
        res.end();
      } else if (err.code === 'NO_SPEECH') {
        res.status(400).json({ error: err.message });
      } else {
        next(err);
      }
    }
  });

  // LLM 聊天
  app.post('/api/llm/chat', async (req, res) => {
    try {
      const { vendor, messages, stream = true } = req.body;

      if (!vendor) {
        return res.status(400).json({ error: '缺少 vendor 参数' });
      }
      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: '缺少 messages 参数' });
      }

      let provider;
      try {
        provider = getProvider(vendor, config.vendors);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      if (!stream) {
        // 非流式：返回 JSON
        const content = await provider.chat(messages, { stream: false });
        res.json({ content });
        return;
      }

      // 流式：返回 SSE
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let hasSentData = false;

      await provider.chat(messages, {
        stream: true,
        onChunk(chunk) {
          hasSentData = true;
          res.write(`data: ${JSON.stringify({ content: chunk })}\n\n`);
        },
        onDone() {
          res.write(`event: done\ndata: {}\n\n`);
          res.end();
        },
      });

      if (!hasSentData) {
        res.write(`data: ${JSON.stringify({ content: '' })}\n\n`);
        res.write(`event: done\ndata: {}\n\n`);
        res.end();
      }
    } catch (err) {
      // 如果 headers 已发送，通过 SSE 发送错误
      if (res.headersSent) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
        res.end();
      } else {
        res.status(500).json({ error: err.message });
      }
    }
  });
}

module.exports = registerRoutes;
