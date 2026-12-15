'use strict';

const { getProvider, getAsrProvider, getAvailableProviders } = require('./providers/index');
const { runVoiceChat, runVoiceReply } = require('./voice-chat');
const { DashScopeAsrStream } = require('./asr-stream');
const config = require('./config');

function sendJson(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

/**
 * WebSocket 聊天处理器
 * @param {import('ws').WebSocket} ws
 * @param {import('http').IncomingMessage} req
 */
function handleChatWebSocket(ws, req) {
  const available = getAvailableProviders(config.vendors);
  let currentVendor = available.length > 0 ? available[0].id : 'dashscope';
  const messages = [];
  let asrSession = null;
  let voiceTts = true;
  let voiceBusy = false;

  async function finishVoiceAndReply() {
    if (voiceBusy) return;
    const session = asrSession;
    asrSession = null;
    if (!session) {
      sendJson(ws, { type: 'error', message: '当前没有进行中的语音流' });
      return;
    }

    voiceBusy = true;
    try {
      let transcript = '';
      try {
        transcript = await session.finish();
      } catch (err) {
        console.error('[ASR stream finish]', err.message);
      }

      if (!transcript) {
        const wav = session.getCollectedWav();
        if (wav) {
          const asr = getAsrProvider(undefined, config.vendors);
          const result = await asr.transcribe({ buffer: wav, mimeType: 'audio/wav' });
          transcript = result.text || '';
        }
      }

      transcript = String(transcript || '').trim();
      if (!transcript) {
        sendJson(ws, { type: 'error', message: '未识别到语音内容' });
        return;
      }

      messages.push({ role: 'user', content: transcript });
      sendJson(ws, { type: 'transcript', content: transcript });

      const reply = await runVoiceReply({
        transcript,
        vendor: currentVendor,
        history: messages.slice(0, -1),
        tts: voiceTts,
        onChunk(chunk) {
          sendJson(ws, { type: 'chunk', content: chunk });
        },
      });

      messages.push({ role: 'assistant', content: reply.content });
      if (reply.audio?.base64) {
        sendJson(ws, {
          type: 'audio',
          audio: reply.audio.base64,
          mimeType: reply.audio.mimeType,
        });
      }
      sendJson(ws, { type: 'done', content: reply.content });
    } catch (err) {
      sendJson(ws, { type: 'error', message: `语音聊天失败: ${err.message}` });
    } finally {
      voiceBusy = false;
      session.close();
    }
  }

  ws.on('message', async (data, isBinary) => {
    try {
      if (isBinary) {
        if (asrSession) {
          asrSession.sendPcm(Buffer.isBuffer(data) ? data : Buffer.from(data));
        }
        return;
      }

      const text = Buffer.isBuffer(data) ? data.toString('utf-8') : String(data);
      const msg = JSON.parse(text);

      switch (msg.type) {
        case 'set_vendor':
          if (msg.vendor) {
            try {
              getProvider(msg.vendor, config.vendors);
              currentVendor = msg.vendor;
              sendJson(ws, { type: 'vendor_changed', vendor: currentVendor });
            } catch (err) {
              sendJson(ws, { type: 'error', message: err.message });
            }
          }
          break;

        case 'clear':
          messages.length = 0;
          sendJson(ws, { type: 'cleared' });
          break;

        case 'chat':
          if (!msg.content) {
            sendJson(ws, { type: 'error', message: '缺少 content' });
            return;
          }
          messages.push({ role: 'user', content: msg.content });
          sendJson(ws, { type: 'user_message', content: msg.content });
          try {
            const provider = getProvider(currentVendor, config.vendors);
            let fullContent = '';
            await provider.chat(messages, {
              stream: true,
              onChunk(chunk) {
                fullContent += chunk;
                sendJson(ws, { type: 'chunk', content: chunk });
              },
              onDone() {
                messages.push({ role: 'assistant', content: fullContent });
                sendJson(ws, { type: 'done', content: fullContent });
              },
            });
          } catch (err) {
            sendJson(ws, { type: 'error', message: `API 调用失败: ${err.message}` });
          }
          break;

        case 'voice_start': {
          if (asrSession) {
            try { asrSession.close(); } catch { /* ignore */ }
            asrSession = null;
          }
          voiceTts = msg.tts !== false;
          const dash = config.vendors.dashscope;
          asrSession = new DashScopeAsrStream({
            apiKey: dash.apiKey,
            model: dash.asrStreamModel,
            url: dash.asrWsUrl,
            language: msg.language || 'zh',
            onPartial(text) {
              if (text) sendJson(ws, { type: 'transcript_partial', content: text });
            },
            onError(err) {
              console.error('[ASR stream]', err.message);
            },
          });
          try {
            await asrSession.start();
            sendJson(ws, { type: 'voice_ready', format: 'pcm', sampleRate: 16000 });
          } catch (err) {
            console.error('[ASR stream start]', err.message);
            sendJson(ws, {
              type: 'voice_ready',
              format: 'pcm',
              sampleRate: 16000,
              fallback: true,
              message: '实时识别暂不可用，将在说完后整段识别',
            });
          }
          break;
        }

        case 'voice_chunk': {
          if (!asrSession) {
            sendJson(ws, { type: 'error', message: '请先发送 voice_start' });
            return;
          }
          const b64 = msg.audio || msg.content;
          if (!b64) return;
          asrSession.sendPcm(Buffer.from(b64, 'base64'));
          break;
        }

        case 'voice_end':
          await finishVoiceAndReply();
          break;

        case 'voice': {
          const audioB64 = msg.audio || msg.content;
          if (!audioB64) {
            sendJson(ws, { type: 'error', message: '缺少 audio' });
            return;
          }
          let buffer;
          try {
            buffer = Buffer.from(audioB64, 'base64');
          } catch {
            sendJson(ws, { type: 'error', message: '音频 base64 无效' });
            return;
          }
          if (!buffer.length) {
            sendJson(ws, { type: 'error', message: '音频为空' });
            return;
          }
          try {
            const result = await runVoiceChat({
              buffer,
              mimeType: msg.mimeType || msg.mime_type || 'audio/webm',
              language: msg.language,
              vendor: currentVendor,
              asrVendor: msg.asrVendor || msg.asr_vendor,
              history: messages,
              tts: msg.tts !== false,
              onTranscript(info) {
                messages.push({ role: 'user', content: info.text });
                sendJson(ws, { type: 'transcript', content: info.text });
              },
              onChunk(chunk) {
                sendJson(ws, { type: 'chunk', content: chunk });
              },
            });
            messages.push({ role: 'assistant', content: result.content });
            if (result.audio?.base64) {
              sendJson(ws, {
                type: 'audio',
                audio: result.audio.base64,
                mimeType: result.audio.mimeType,
              });
            }
            sendJson(ws, { type: 'done', content: result.content });
          } catch (err) {
            sendJson(ws, { type: 'error', message: `语音聊天失败: ${err.message}` });
          }
          break;
        }

        case 'get_vendors':
          sendJson(ws, { type: 'vendors', vendors: getAvailableProviders(config.vendors) });
          break;

        default:
          sendJson(ws, { type: 'error', message: `未知消息类型: ${msg.type}` });
      }
    } catch (err) {
      sendJson(ws, { type: 'error', message: `消息格式错误: ${err.message}` });
    }
  });

  ws.on('close', () => {
    if (asrSession) {
      asrSession.close();
      asrSession = null;
    }
  });

  sendJson(ws, {
    type: 'hello',
    message: 'AI Chat WebSocket 已连接',
    vendor: currentVendor,
  });
}

module.exports = handleChatWebSocket;
