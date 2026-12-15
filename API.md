# AI-Server 接口文档

> 项目名：`ai-server`  
> 描述：AI 服务中间层，代理 LLM 文本聊天与语音聊天（ASR + LLM + TTS）请求到多家供应商（阿里通义、Google Gemini、DeepSeek、火山方舟）。  
> 启动方式：`npm start`（默认 8080 端口，通过 `.env` 中 `PORT` 配置）

---

## 目录

1. [通用约定](#通用约定)
2. [REST API](#rest-api)
   - [`GET /api/health` — 健康检查](#get-apihealth--健康检查)
   - [`GET /api/vendors` — 获取供应商列表](#get-apivendors--获取供应商列表)
   - [`POST /api/llm/chat` — LLM 聊天](#post-apillmchat--llm-聊天)
   - [`POST /api/asr` — 语音识别](#post-apiasr--语音识别)
   - [`POST /api/llm/voice-chat` — 语音聊天](#post-apillmvoice-chat--语音聊天)
3. [WebSocket](#websocket)
   - [`ws://host:port/ws/chat` — WebSocket 聊天](#wshostportws--websocket-聊天)
4. [供应商配置](#供应商配置)
5. [错误处理](#错误处理)

---

## 通用约定

| 项目 | 说明 |
|------|------|
| **基础地址** | `http://localhost:8080`（默认） |
| **请求体** | `Content-Type: application/json` |
| **响应体** | `application/json`（非流式）或 `text/event-stream`（流式） |
| **编码** | UTF-8 |
| **CORS** | 允许所有来源（`Access-Control-Allow-Origin: *`） |
| **鉴权** | API Key 在服务端配置（`.env`），不对外暴露接口 |

---

## REST API

### `GET /api/health` — 健康检查

检查服务是否正常运行。

**请求示例：**

```
GET /api/health
```

**响应示例：**

```json
{
  "status": "ok",
  "uptime": 1234.56
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `status` | `string` | 固定为 `"ok"` |
| `uptime` | `number` | 服务已运行秒数 |

---

### `GET /api/vendors` — 获取供应商列表

返回当前已配置 API Key 的所有可用供应商。

**请求示例：**

```
GET /api/vendors
```

**响应示例：**

```json
{
  "vendors": [
    {
      "id": "dashscope",
      "name": "阿里通义 (DashScope)",
      "model": "qwen-plus"
    },
    {
      "id": "nvidia",
      "name": "NVIDIA NIM",
      "model": "nvidia/llama-3.1-nemotron-70b-instruct"
    },
    {
      "id": "deepseek",
      "name": "DeepSeek",
      "model": "deepseek-chat"
    }
  ]
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `vendors` | `array` | 供应商列表，每一项包含： |
| └ `id` | `string` | 供应商标识（如 `dashscope`、`gemini`、`deepseek`、`volcark`） |
| └ `name` | `string` | 供应商显示名称 |
| └ `model` | `string` | 当前使用的聊天模型名 |
| └ `asr` | `boolean` | 是否支持语音识别 |
| └ `asrModel` | `string\|null` | 语音识别所用模型 |

> ⚠️ 仅返回 `.env` 中已配置 `apiKey` 的供应商。

---

### `POST /api/llm/chat` — LLM 聊天

向指定供应商的大语言模型发送聊天请求，支持流式（SSE）和非流式（JSON）两种模式。

#### 请求体

```json
{
  "vendor": "dashscope",
  "messages": [
    { "role": "system", "content": "你是一个助手" },
    { "role": "user", "content": "你好" }
  ],
  "stream": true
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `vendor` | `string` | **是** | 供应商标识，取值 `dashscope`、`gemini`、`deepseek`、`volcark`、`nvidia` 之一 |
| `messages` | `array` | **是** | 消息列表，格式同 OpenAI API：`[{role, content}]` |
| `stream` | `boolean` | 否 | 是否流式输出，默认 `true` |

---

#### 非流式响应（`stream: false`）

```
HTTP/1.1 200 OK
Content-Type: application/json
```

```json
{
  "content": "你好！有什么可以帮你的吗？"
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `content` | `string` | LLM 返回的完整回复文本 |

---

#### 流式响应（`stream: true`）

```
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
X-Accel-Buffering: no
```

**数据块（chunk）：**

```
data: {"content":"你好"}

data: {"content":"！有"}

data: {"content":"什么"}

event: done
data: {}
```

| 事件类型 | 触发时机 | 数据字段 | 说明 |
|----------|----------|----------|------|
| `message`（默认） | 每个 token 到达 | `{ "content": "<token>" }` | 流式输出片段，逐块推送 |
| `done` | 全部完成 | `{}` | 标记流结束 |
| `error` | 发生错误（headers 已发送后） | `{ "error": "<错误信息>" }` | 错误信息 |

> **注意：** 流式模式下，若服务端已发送响应头（`headersSent`）后出错，错误会以 SSE `error` 事件推送；否则返回常规 JSON 错误响应。

---

### `POST /api/asr` — 语音识别

客户端上传语音数据，服务端转发给上游 ASR 接口，返回识别文本。

当前支持：`dashscope`（默认，`qwen3-asr-flash`）、`gemini`（用聊天模型做转写）。DeepSeek / 火山方舟 / NVIDIA 暂不支持。

音频上限 10MB。未指定 `vendor` 时优先使用 DashScope，否则 Gemini。

#### 方式一：multipart 上传文件（推荐）

```
POST /api/asr
Content-Type: multipart/form-data

file: <音频文件>
vendor: dashscope
language: zh
```

```bash
curl -X POST http://localhost:8080/api/asr \
  -F "file=@voice.webm;type=audio/webm" \
  -F "vendor=dashscope"
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `file` 或 `audio` | file | 与 `audio_url` 二选一 | 音频文件（wav / mp3 / webm / ogg / m4a 等） |
| `vendor` | string | 否 | `dashscope` 或 `gemini` |
| `language` | string | 否 | 语言提示，如 `zh`、`en` |
| `audio_url` | string | 否 | 公网可访问的音频 URL |

#### 方式二：JSON + Base64

```json
{
  "vendor": "dashscope",
  "mimeType": "audio/webm",
  "audio": "<base64 或 data:audio/webm;base64,...>",
  "language": "zh"
}
```

也可用 `"audio_url": "https://example.com/a.wav"` 代替 `audio`。

#### 方式三：原始音频字节

```
POST /api/asr?vendor=dashscope
Content-Type: audio/webm

<raw audio bytes>
```

#### 成功响应

```json
{
  "text": "你好，帮我查一下天气",
  "vendor": "dashscope",
  "model": "qwen3-asr-flash",
  "language": "zh"
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `text` | string | 识别出的文字 |
| `vendor` | string | 实际使用的供应商 |
| `model` | string | 实际使用的 ASR 模型 |
| `language` | string\|null | 识别到的语言（若上游返回） |

#### 错误响应

```json
{ "error": "缺少音频。请用 multipart 字段 file/audio、JSON 的 audio(base64) / audio_url，或直接上传 audio/* 原始字节" }
```

```json
{ "error": "供应商 \"deepseek\" 不支持语音识别，可用: dashscope, gemini" }
```

---

### `POST /api/llm/voice-chat` — 语音聊天

客户端上传语音，服务端依次：**识别成文字 → 交给当前 LLM 聊天 → 合成语音回复**。

- 识别：`dashscope`（`qwen3-asr-flash`）或 `gemini`
- 聊天：任意已配置的 `vendor`（dashscope / gemini / deepseek / volcark / nvidia）
- 语音回复：默认用 DashScope `qwen3-tts-flash`（`tts=false` 可关闭）

音频上传方式与 [`POST /api/asr`](#post-apiasr--语音识别) 相同。

```bash
curl -X POST http://localhost:8080/api/llm/voice-chat \
  -F "file=@voice.webm;type=audio/webm" \
  -F "vendor=dashscope" \
  -F "stream=false"
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `file` / `audio` / `audio_url` | file/string | 是 | 用户语音 |
| `vendor` | string | 是 | 用于对话的 LLM 供应商 |
| `messages` | array/JSON 字符串 | 否 | 历史对话，格式同 `/api/llm/chat` |
| `stream` | boolean | 否 | 默认 `true`（SSE）；`false` 返回完整 JSON |
| `tts` | boolean | 否 | 默认 `true`，是否合成语音回复 |
| `language` | string | 否 | 识别语言提示，如 `zh` |
| `asr_vendor` | string | 否 | 指定识别供应商，默认自动选 DashScope/Gemini |

#### 非流式响应（`stream=false`）

```json
{
  "transcript": "今天天气怎么样",
  "content": "今天天气不错，适合出门。",
  "vendor": "dashscope",
  "asrVendor": "dashscope",
  "language": "zh",
  "audio": "<wav base64>",
  "audioMime": "audio/wav"
}
```

#### 流式响应（SSE）

```
event: transcript
data: {"content":"今天天气怎么样"}

data: {"content":"今天"}

data: {"content":"天气不错"}

event: done
data: {"content":"今天天气不错。","audio":"<wav base64>","audioMime":"audio/wav"}
```

---

#### LLM 聊天错误响应

**请求参数错误（400）：**

```json
{
  "error": "缺少 vendor 参数"
}
```

```json
{
  "error": "缺少 messages 参数"
}
```

```json
{
  "error": "未知供应商 \"xxx\"，可用: dashscope, gemini, deepseek, volcark, nvidia"
}
```

**服务端错误（500）：**

```json
{
  "error": "供应商 API 调用失败详情"
}
```

---

## WebSocket

### `ws://host:port/ws/chat` — WebSocket 聊天

WebSocket 路径为 `/ws/chat`，支持全双工聊天通信。

#### 连接建立

客户端连接后，服务端立即发送欢迎消息：

```json
{
  "type": "hello",
  "message": "AI Chat WebSocket 已连接",
  "vendor": "dashscope"
}
```

| 字段 | 说明 |
|------|------|
| `vendor` | 当前默认使用的供应商（首个可用的） |

---

#### 客户端 → 服务端消息

| 消息类型 (`type`) | 说明 | 附加字段 |
|-------------------|------|----------|
| `chat` | 发送聊天消息 | `content`: 用户消息文本 |
| `voice` | 语音聊天 | `audio`: base64；`mimeType`；`tts`（默认 true） |
| `set_vendor` | 切换供应商 | `vendor`: 供应商标识 |
| `clear` | 清空聊天历史 | 无 |
| `get_vendors` | 获取可用供应商列表 | 无 |

---

##### `chat` — 发送聊天消息

**请求：**

```json
{
  "type": "chat",
  "content": "你好，介绍一下你自己"
}
```

**响应序列（按顺序）：**

1. **用户消息回显**
   ```json
   {
     "type": "user_message",
     "content": "你好，介绍一下你自己"
   }
   ```
2. **逐块推流**（每条消息一个 token 片段）
   ```json
   {
     "type": "chunk",
     "content": "你好"
   }
   ```
3. **完成通知**
   ```json
   {
     "type": "done",
     "content": "你好！我是AI助手，很高兴为你服务……"
   }
   ```

> 服务端维护对话历史，`done` 消息中的 `content` 为完整回复，会自动追加到历史中供后续对话使用。

---

##### `set_vendor` — 切换供应商

**请求：**

```json
{
  "type": "set_vendor",
  "vendor": "deepseek"
}
```

**成功响应：**

```json
{
  "type": "vendor_changed",
  "vendor": "deepseek"
}
```

**错误响应（供应商未配置或不存在）：**

```json
{
  "type": "error",
  "message": "未知供应商 \"xxx\"，可用: dashscope, gemini, deepseek, volcark, nvidia"
}
```

---

##### `clear` — 清空历史

**请求：**

```json
{
  "type": "clear"
}
```

**响应：**

```json
{
  "type": "cleared"
}
```

> 清空消息历史后，后续 `chat` 请求将从零开始。

---

##### `get_vendors` — 获取供应商列表

**请求：**

```json
{
  "type": "get_vendors"
}
```

**响应：**

```json
{
  "type": "vendors",
  "vendors": [
    { "id": "dashscope", "name": "阿里通义 (DashScope)", "model": "qwen-plus" },
    { "id": "nvidia", "name": "NVIDIA NIM", "model": "nvidia/llama-3.1-nemotron-70b-instruct" },
    { "id": "deepseek", "name": "DeepSeek", "model": "deepseek-chat" }
  ]
}
```

---

#### 服务端 → 客户端消息汇总

| `type` | 触发时机 | 附加字段 |
|--------|----------|----------|
| `hello` | 连接建立 | `message`, `vendor` |
| `user_message` | 收到用户 `chat` 请求 | `content` |
| `transcript` | 语音识别完成 | `content`（识别文本） |
| `chunk` | 流式输出每个 token | `content` |
| `audio` | 语音回复就绪 | `audio`（base64）、`mimeType` |
| `done` | LLM 回复完成 | `content`（完整回复） |
| `vendor_changed` | 供应商切换成功 | `vendor` |
| `vendors` | 响应 `get_vendors` | `vendors` |
| `cleared` | 历史已清空 | 无 |
| `error` | 任何错误发生 | `message` |

---

## 供应商配置

在 `.env` 文件中按以下格式配置各供应商的 API Key 和模型：

```env
# 阿里通义 (DashScope)
DASHSCOPE_API_KEY=sk-xxxx
DASHSCOPE_MODEL=qwen-plus
DASHSCOPE_ASR_MODEL=qwen3-asr-flash
DASHSCOPE_TTS_MODEL=qwen3-tts-flash
DASHSCOPE_TTS_VOICE=Cherry
DASHSCOPE_TTS_LANGUAGE=Chinese

# Google Gemini
GEMINI_API_KEY=AIzaxxxx
GEMINI_MODEL=gemini-2.0-flash

# DeepSeek
DEEPSEEK_API_KEY=sk-xxxx
DEEPSEEK_MODEL=deepseek-chat

# 火山方舟 (豆包)
VOLC_ARK_API_KEY=xxxx
VOLC_ARK_ENDPOINT_ID=doubao-seed-2-0-mini-260215

# NVIDIA NIM
NVIDIA_API_KEY=nvapi-xxxx
NVIDIA_MODEL=nvidia/llama-3.3-nemotron-super-49b-v1
```

| 供应商 | 标识 (`id`) | 默认模型 | API 端点（Base URL） |
|--------|-------------|----------|----------------------|
| 阿里通义 (DashScope) | `dashscope` | `qwen-plus` | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| Google Gemini | `gemini` | `gemini-2.0-flash` | `https://generativelanguage.googleapis.com/v1beta` |
| DeepSeek | `deepseek` | `deepseek-chat` | `https://api.deepseek.com/v1` |
| 火山方舟 (豆包) | `volcark` | `doubao-seed-2-0-mini-260215` | `https://ark.cn-beijing.volces.com/api/v3` |
| **NVIDIA NIM** | **`nvidia`** | **`nvidia/llama-3.3-nemotron-super-49b-v1`** | **`https://integrate.api.nvidia.com/v1`** |

> 各供应商后端均使用 OpenAI 兼容格式调用 `POST /chat/completions`。
>
> **NVIDIA NIM 可用模型列表：** `GET https://integrate.api.nvidia.com/v1/models` 可查询所有可用模型。该账户已验证可用的模型包括 `nvidia/llama-3.3-nemotron-super-49b-v1`、`meta/llama-4-maverick-17b-128e-instruct` 等。

---

## 错误处理

### HTTP 错误码

| 状态码 | 含义 | 常见场景 |
|--------|------|----------|
| `400` | 请求参数错误 | 缺少 `vendor`、`messages`、音频，或供应商不支持 ASR |
| `500` | 服务端内部错误 | 供应商 API 调用失败、网络异常 |

### 统一错误格式

```json
{
  "error": "错误描述信息"
}
```

---

> **文档版本：** v1.0.0  
> **最后更新：** 2025-07  
> **项目地址：** `ai-server/`
