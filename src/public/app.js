'use strict';

// =============================
// DOM 引用
// =============================

const vendorSelect = document.getElementById('vendorSelect');
const modeSelect = document.getElementById('modeSelect');
const clearBtn = document.getElementById('clearBtn');
const chatArea = document.getElementById('chatArea');
const welcomeMsg = document.getElementById('welcomeMsg');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');
const micBtn = document.getElementById('micBtn');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');

// =============================
// 状态
// =============================

let ws = null;
let abortController = null;
let currentVendor = '';
let isStreaming = false;
let assistantMsgEl = null;
let mediaRecorder = null;
let audioChunks = [];
let isRecording = false;
let sseHistory = [];
let currentAudio = null;
let userVoiceEl = null;
let audioCtx = null;
let audioProcessor = null;
let audioSource = null;
let micStream = null;
let vadSpeechStarted = false;
let vadLastSpeechAt = 0;
let vadStartedAt = 0;
let vadEnding = false;

const VAD_SPEECH_RMS = 0.018;
const VAD_MIN_SPEECH_MS = 450;
const VAD_SILENCE_MS = 1100;
const VAD_MAX_MS = 30000;
const VAD_NO_SPEECH_MS = 8000;

// 计算基础路径，支持反向代理子路径部署（如 nginx location /ai/）
// 例: /ai/ → /ai ; / → ''
const BASE_PATH = location.pathname.replace(/\/[^/]*$/, '');

// =============================
// 工具函数
// =============================

function setStatus(connected, text) {
  statusDot.className = 'status-dot ' + (connected ? 'connected' : 'disconnected');
  statusText.textContent = text;
  sendBtn.disabled = !connected;
}

function addMessage(role, content, streaming = false) {
  // 移除欢迎消息
  welcomeMsg.style.display = 'none';

  const div = document.createElement('div');
  div.className = `message ${role}`;

  const meta = document.createElement('div');
  meta.className = 'meta';

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = role === 'user' ? 'U' : 'AI';

  const label = document.createElement('span');
  label.className = 'role-label';
  label.textContent = role === 'user' ? '你' : (currentVendor ? getVendorName(currentVendor) : 'AI');

  meta.appendChild(avatar);
  meta.appendChild(label);
  div.appendChild(meta);

  const bubble = document.createElement('div');
  bubble.className = 'bubble' + (streaming ? ' streaming' : '');
  bubble.textContent = content;
  div.appendChild(bubble);

  chatArea.appendChild(div);
  chatArea.scrollTop = chatArea.scrollHeight;

  return { container: div, bubble };
}

function getVendorName(vendorId) {
  const opt = vendorSelect.querySelector(`option[value="${vendorId}"]`);
  return opt ? opt.textContent : vendorId;
}

function playAudioBase64(base64, mimeType) {
  if (!base64) return;
  try {
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.src = '';
    }
    currentAudio = new Audio(`data:${mimeType || 'audio/wav'};base64,${base64}`);
    currentAudio.play().catch((err) => {
      console.warn('播放语音失败:', err);
    });
  } catch (err) {
    console.warn('播放语音失败:', err);
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function restoreStatus() {
  const mode = modeSelect.value;
  if (mode === 'ws') {
    const connected = !!(ws && ws.readyState === WebSocket.OPEN);
    setStatus(connected, connected ? 'WebSocket 已连接' : 'WebSocket 已断开');
  } else {
    setStatus(true, 'SSE (REST) 模式');
  }
}

function showError(message) {
  const div = document.createElement('div');
  div.style.cssText = 'text-align:center;padding:8px;color:var(--danger);font-size:0.85rem;';
  div.textContent = '❌ ' + message;
  chatArea.appendChild(div);
  chatArea.scrollTop = chatArea.scrollHeight;
}

// =============================
// 供应商列表加载
// =============================

async function loadVendors() {
  try {
    // 10秒超时，防止请求挂起导致永久显示"加载中"
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    const res = await fetch(BASE_PATH + '/api/vendors', { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }

    const data = await res.json();
    vendorSelect.innerHTML = '';

    if (data.vendors && data.vendors.length > 0) {
      data.vendors.forEach(v => {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = `${v.name} (${v.model})`;
        opt.dataset.model = v.model;
        vendorSelect.appendChild(opt);
      });
      vendorSelect.value = data.vendors[0].id;
      currentVendor = data.vendors[0].id;
    } else {
      vendorSelect.innerHTML = '<option value="">无可用供应商（请配置 API Key）</option>';
    }
  } catch (err) {
    vendorSelect.innerHTML = '<option value="">加载失败</option>';
    const msg = err.name === 'AbortError'
      ? '加载供应商列表超时，请检查网络连接'
      : '加载供应商列表失败: ' + err.message;
    showError(msg);
  }
}

// =============================
// WebSocket 连接
// =============================

function connectWebSocket() {
  if (ws) {
    ws.close();
    ws = null;
  }

  setStatus(false, '正在连接...');
  statusDot.className = 'status-dot connecting';

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${location.host}${BASE_PATH}/ws/chat`;

  ws = new WebSocket(wsUrl);
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    setStatus(true, 'WebSocket 已连接');
    ws.send(JSON.stringify({ type: 'set_vendor', vendor: currentVendor }));
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);

      switch (msg.type) {
        case 'hello':
          break;

        case 'vendor_changed':
          currentVendor = msg.vendor;
          break;

        case 'voice_ready':
          setStatus(true, msg.fallback ? '语音流已开始（整段识别）' : '正在语音流识别...');
          break;

        case 'transcript_partial':
          if (!userVoiceEl) {
            const result = addMessage('user', msg.content, true);
            userVoiceEl = result.bubble;
          } else {
            userVoiceEl.textContent = msg.content;
            chatArea.scrollTop = chatArea.scrollHeight;
          }
          break;

        case 'transcript':
          if (userVoiceEl) {
            userVoiceEl.textContent = msg.content;
            userVoiceEl.classList.remove('streaming');
            userVoiceEl = null;
          } else {
            addMessage('user', msg.content);
          }
          break;

        case 'audio':
          playAudioBase64(msg.audio, msg.mimeType);
          break;

        case 'user_message':
          // 文本聊天时前端已显示；语音聊天走 transcript
          break;

        case 'chunk':
          if (!assistantMsgEl) {
            const result = addMessage('assistant', '', true);
            assistantMsgEl = result.bubble;
          }
          assistantMsgEl.textContent += msg.content;
          chatArea.scrollTop = chatArea.scrollHeight;
          break;

        case 'done':
          if (assistantMsgEl) {
            assistantMsgEl.classList.remove('streaming');
            assistantMsgEl = null;
          }
          isStreaming = false;
          restoreStatus();
          break;

        case 'error':
          showError(msg.message);
          if (assistantMsgEl) {
            assistantMsgEl.classList.remove('streaming');
            assistantMsgEl = null;
          }
          isStreaming = false;
          restoreStatus();
          break;

        case 'vendors':
          // 从 WS 获取供应商列表 (备用)
          break;

        case 'cleared':
          break;
      }
    } catch (err) {
      console.error('WS 消息解析失败:', err);
    }
  };

  ws.onclose = () => {
    setStatus(false, 'WebSocket 已断开');
    statusDot.className = 'status-dot disconnected';
    ws = null;
  };

  ws.onerror = (err) => {
    console.error('WebSocket 错误:', err);
    if (ws) ws.close();
  };
}

// =============================
// SSE (REST) 流式请求
// =============================

async function sendSSE(messages, content) {
  sseHistory.push({ role: 'user', content });
  // 显示用户消息
  addMessage('user', content);

  // 创建助手消息容器
  const result = addMessage('assistant', '', true);
  assistantMsgEl = result.bubble;
  isStreaming = true;

  abortController = new AbortController();

  try {
    const res = await fetch(BASE_PATH + '/api/llm/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendor: currentVendor,
        messages,
        stream: true,
      }),
      signal: abortController.signal,
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`HTTP ${res.status}: ${err}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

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
            if (json.content !== undefined) {
              assistantMsgEl.textContent += json.content;
              chatArea.scrollTop = chatArea.scrollHeight;
            }
          } catch {
            // skip
          }
        } else if (trimmed.startsWith('event: done')) {
          // done event
        }
      }
    }
    const reply = assistantMsgEl ? assistantMsgEl.textContent : '';
    if (reply) sseHistory.push({ role: 'assistant', content: reply });
  } catch (err) {
    if (err.name !== 'AbortError') {
      showError(err.message);
    }
  } finally {
    if (assistantMsgEl) {
      assistantMsgEl.classList.remove('streaming');
    }
    assistantMsgEl = null;
    isStreaming = false;
    abortController = null;
  }
}

// =============================
// 发送消息
// =============================

async function sendMessage() {
  const content = messageInput.value.trim();
  if (!content || isStreaming) return;

  messageInput.value = '';
  messageInput.style.height = 'auto';

  const mode = modeSelect.value;

  if (mode === 'ws') {
    // WebSocket 模式
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showError('WebSocket 未连接，正在重连...');
      connectWebSocket();
      return;
    }

    // 先显示用户消息，再发送给服务端
    addMessage('user', content);
    isStreaming = true;

    ws.send(JSON.stringify({ type: 'chat', content }));
  } else {
    // SSE 模式
    const messages = sseHistory.concat([{ role: 'user', content }]);
    await sendSSE(messages, content);
  }
}

// =============================
// 清空对话
// =============================

function clearChat() {
  // 移除所有消息（保留欢迎消息）
  const messages = chatArea.querySelectorAll('.message');
  messages.forEach(el => el.remove());
  welcomeMsg.style.display = 'block';
  sseHistory = [];
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }

  // WS 模式通知服务端
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'clear' }));
  }
}

// =============================
// 事件绑定
// =============================

// 切换供应商
vendorSelect.addEventListener('change', () => {
  currentVendor = vendorSelect.value;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'set_vendor', vendor: currentVendor }));
  }
  // 更新角色标签
  document.querySelectorAll('.message.assistant .role-label').forEach(el => {
    el.textContent = getVendorName(currentVendor);
  });
});

// 切换模式
modeSelect.addEventListener('change', () => {
  if (modeSelect.value === 'ws') {
    connectWebSocket();
  } else {
    // 关闭 WS
    if (ws) {
      ws.close();
      ws = null;
    }
    setStatus(true, 'SSE (REST) 模式');
  }
});

async function sendVoiceSSE(blob) {
  const mime = blob.type || 'audio/webm';
  const ext = mime.includes('wav') ? 'wav' : mime.includes('mp4') ? 'm4a' : 'webm';
  const form = new FormData();
  form.append('file', blob, `voice.${ext}`);
  form.append('vendor', currentVendor);
  form.append('stream', 'true');
  form.append('tts', 'true');
  form.append('messages', JSON.stringify(sseHistory));

  assistantMsgEl = null;
  isStreaming = true;
  abortController = new AbortController();

  try {
    const res = await fetch(BASE_PATH + '/api/llm/voice-chat', {
      method: 'POST',
      body: form,
      signal: abortController.signal,
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`HTTP ${res.status}: ${err}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
          eventName = 'message';
          continue;
        }
        if (trimmed.startsWith('event: ')) {
          eventName = trimmed.slice(7).trim();
          continue;
        }
        if (!trimmed.startsWith('data: ')) continue;
        let json = {};
        try {
          json = JSON.parse(trimmed.slice(6));
        } catch {
          continue;
        }
        if (eventName === 'transcript' && json.content) {
          addMessage('user', json.content);
          sseHistory.push({ role: 'user', content: json.content });
        } else if (eventName === 'error') {
          throw new Error(json.error || '语音聊天失败');
        } else if (eventName === 'done') {
          if (json.audio) playAudioBase64(json.audio, json.audioMime);
        } else if (json.content !== undefined && eventName === 'message') {
          if (!assistantMsgEl) {
            const result = addMessage('assistant', '', true);
            assistantMsgEl = result.bubble;
          }
          assistantMsgEl.textContent += json.content;
          chatArea.scrollTop = chatArea.scrollHeight;
        }
      }
    }

    const reply = assistantMsgEl ? assistantMsgEl.textContent : '';
    if (reply) sseHistory.push({ role: 'assistant', content: reply });
  } finally {
    if (assistantMsgEl) assistantMsgEl.classList.remove('streaming');
    assistantMsgEl = null;
    isStreaming = false;
    abortController = null;
  }
}

function rmsLevel(float32) {
  let sum = 0;
  for (let i = 0; i < float32.length; i++) sum += float32[i] * float32[i];
  return Math.sqrt(sum / Math.max(1, float32.length));
}

function floatTo16kPcm(float32, inputRate) {
  const targetRate = 16000;
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.round(float32.length / ratio));
  const pcm = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIndex = Math.min(float32.length - 1, Math.floor(i * ratio));
    let s = float32[srcIndex];
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    pcm[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return pcm;
}

function stopMicCapture() {
  try {
    if (audioProcessor) {
      audioProcessor.onaudioprocess = null;
      audioProcessor.disconnect();
    }
    if (audioSource) audioSource.disconnect();
    if (audioCtx && audioCtx.state !== 'closed') audioCtx.close();
  } catch {
    // ignore
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
  }
  audioProcessor = null;
  audioSource = null;
  audioCtx = null;
  micStream = null;
}

function waitForWsOpen(timeoutMs = 8000) {
  if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('WebSocket 连接超时'));
      }
    }, 50);
  });
}

async function startVoiceStream() {
  if (modeSelect.value !== 'ws') {
    modeSelect.value = 'ws';
    connectWebSocket();
  } else if (!ws || ws.readyState !== WebSocket.OPEN) {
    connectWebSocket();
  }
  await waitForWsOpen();

  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  audioSource = audioCtx.createMediaStreamSource(micStream);
  audioProcessor = audioCtx.createScriptProcessor(4096, 1, 1);
  vadSpeechStarted = false;
  vadLastSpeechAt = 0;
  vadStartedAt = Date.now();
  vadEnding = false;
  audioProcessor.onaudioprocess = (event) => {
    if (!ws || ws.readyState !== WebSocket.OPEN || !isRecording) return;
    const input = event.inputBuffer.getChannelData(0);
    const pcm = floatTo16kPcm(input, audioCtx.sampleRate);
    ws.send(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));

    const now = Date.now();
    const rms = rmsLevel(input);
    if (rms >= VAD_SPEECH_RMS) {
      if (!vadSpeechStarted) vadSpeechStarted = now - vadStartedAt >= 80;
      vadLastSpeechAt = now;
    }
    const spokenMs = vadLastSpeechAt ? vadLastSpeechAt - vadStartedAt : 0;
    if (vadSpeechStarted && spokenMs >= VAD_MIN_SPEECH_MS && now - vadLastSpeechAt >= VAD_SILENCE_MS) {
      autoEndRecording('检测到停顿，自动结束');
      return;
    }
    if (!vadSpeechStarted && now - vadStartedAt >= VAD_NO_SPEECH_MS) {
      autoEndRecording('没有听到说话，已结束');
      return;
    }
    if (now - vadStartedAt >= VAD_MAX_MS) {
      autoEndRecording('已到最长录音时间');
    }
  };
  const mute = audioCtx.createGain();
  mute.gain.value = 0;
  audioSource.connect(audioProcessor);
  audioProcessor.connect(mute);
  mute.connect(audioCtx.destination);

  userVoiceEl = null;
  ws.send(JSON.stringify({
    type: 'voice_start',
    format: 'pcm',
    sampleRate: 16000,
    tts: true,
  }));
}

async function stopVoiceStream() {
  stopMicCapture();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'voice_end' }));
  }
}

async function endRecording(reason) {
  if (!isRecording) return;
  isRecording = false;
  vadEnding = true;
  micBtn.classList.remove('recording');
  micBtn.textContent = '🎤';
  isStreaming = true;
  setStatus(true, reason || '正在识别并回答...');
  await stopVoiceStream();
}

function autoEndRecording(reason) {
  if (!isRecording || vadEnding) return;
  endRecording(reason);
}

async function toggleRecording() {
  if (isStreaming && !isRecording) return;

  if (isRecording) {
    await endRecording('正在识别并回答...');
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError('当前浏览器不支持录音');
    return;
  }

  try {
    await startVoiceStream();
    isRecording = true;
    micBtn.classList.add('recording');
    micBtn.textContent = '■';
    setStatus(true, '请说话，停顿约 1 秒会自动结束');
  } catch (err) {
    stopMicCapture();
    isRecording = false;
    showError('无法开始语音流: ' + err.message);
    restoreStatus();
  }
}

// 发送
sendBtn.addEventListener('click', sendMessage);
micBtn.addEventListener('click', toggleRecording);

// Enter 发送
messageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// 自动调整输入框高度
messageInput.addEventListener('input', () => {
  messageInput.style.height = 'auto';
  messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
});

// 清空
clearBtn.addEventListener('click', clearChat);

// =============================
// 初始化
// =============================

async function init() {
  await loadVendors();

  // 默认使用 WebSocket 模式
  modeSelect.value = 'ws';
  connectWebSocket();
}

init();
