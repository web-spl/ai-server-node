'use strict';

const MIME_BY_EXT = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  mp4: 'audio/mp4',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  amr: 'audio/amr',
};

function guessMime(filename, contentType) {
  if (contentType) {
    const mime = contentType.split(';')[0].trim().toLowerCase();
    if (mime && mime !== 'application/octet-stream') return mime;
  }
  const ext = String(filename || '').split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || 'audio/wav';
}

function parseDataUriOrBase64(str, fallbackMime) {
  const text = String(str || '');
  const m = text.match(/^data:([^;,]+);base64,(.+)$/s);
  if (m) {
    return { mimeType: m[1], buffer: Buffer.from(m[2], 'base64') };
  }
  return { mimeType: fallbackMime || 'audio/wav', buffer: Buffer.from(text, 'base64') };
}

function parseMultipart(buffer, contentType) {
  const m = String(contentType).match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!m) {
    throw new Error('multipart 缺少 boundary');
  }

  const boundary = Buffer.from(`--${(m[1] || m[2]).trim()}`);
  const fields = {};
  let file = null;
  let idx = buffer.indexOf(boundary);
  if (idx < 0) {
    throw new Error('无法解析 multipart 音频');
  }

  while (idx >= 0) {
    let partStart = idx + boundary.length;
    if (buffer[partStart] === 0x2d && buffer[partStart + 1] === 0x2d) break;
    if (buffer[partStart] === 0x0d && buffer[partStart + 1] === 0x0a) partStart += 2;

    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), partStart);
    if (headerEnd < 0) break;

    const nextBoundary = buffer.indexOf(boundary, headerEnd + 4);
    if (nextBoundary < 0) break;

    let dataEnd = nextBoundary;
    if (dataEnd >= 2 && buffer[dataEnd - 2] === 0x0d && buffer[dataEnd - 1] === 0x0a) {
      dataEnd -= 2;
    }

    const headers = buffer.slice(partStart, headerEnd).toString('utf8');
    const data = buffer.slice(headerEnd + 4, dataEnd);
    const nameMatch = headers.match(/name="([^"]+)"/i);
    const filenameMatch = headers.match(/filename="([^"]*)"/i);
    const ctMatch = headers.match(/Content-Type:\s*([^\r\n]+)/i);
    const name = nameMatch ? nameMatch[1] : '';

    if (filenameMatch || name === 'file' || name === 'audio') {
      const filename = filenameMatch ? filenameMatch[1] : '';
      file = {
        filename,
        mimeType: guessMime(filename, ctMatch ? ctMatch[1].trim() : ''),
        buffer: data,
      };
    } else if (name) {
      fields[name] = data.toString('utf8');
    }

    idx = nextBoundary;
  }

  return { fields, file };
}

/**
 * 从 HTTP 请求中取出音频：
 * - multipart/form-data: file / audio 字段
 * - application/json: { audio: base64 或 data URI, audio_url, vendor, language, mimeType }
 * - audio/* 或 application/octet-stream: 原始音频字节
 */
function parseOptionalBool(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return !['0', 'false', 'no', 'off'].includes(String(value).trim().toLowerCase());
}

function parseMessagesField(value) {
  if (!value) return undefined;
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseAudioRequest(req) {
  const contentType = req.headers['content-type'] || '';
  let vendor;
  let language;
  let audioUrl;
  let mimeType;
  let buffer;
  let filename;
  let tts;
  let stream;
  let messages;
  let asrVendor;

  if (Buffer.isBuffer(req.body)) {
    if (contentType.includes('multipart/form-data')) {
      const { fields, file } = parseMultipart(req.body, contentType);
      vendor = fields.vendor;
      language = fields.language;
      audioUrl = fields.audio_url || fields.url;
      tts = fields.tts;
      stream = fields.stream;
      messages = fields.messages;
      asrVendor = fields.asr_vendor || fields.asrVendor;
      if (file && file.buffer && file.buffer.length) {
        buffer = file.buffer;
        mimeType = file.mimeType;
        filename = file.filename;
      }
    } else if (req.body.length) {
      buffer = req.body;
      mimeType = guessMime('', contentType);
    }
  } else if (req.body && typeof req.body === 'object') {
    vendor = req.body.vendor;
    language = req.body.language;
    audioUrl = req.body.audio_url || req.body.url;
    mimeType = req.body.mimeType || req.body.mime_type;
    tts = req.body.tts;
    stream = req.body.stream;
    messages = req.body.messages;
    asrVendor = req.body.asr_vendor || req.body.asrVendor;
    if (req.body.audio) {
      const parsed = parseDataUriOrBase64(req.body.audio, mimeType);
      buffer = parsed.buffer;
      mimeType = mimeType || parsed.mimeType;
    }
  }

  vendor = (vendor || req.query.vendor || '').trim() || undefined;
  language = (language || req.query.language || '').trim() || undefined;
  audioUrl = (audioUrl || req.query.audio_url || '').trim() || undefined;
  asrVendor = (asrVendor || req.query.asr_vendor || '').trim() || undefined;

  return {
    vendor,
    language,
    audioUrl,
    mimeType,
    buffer,
    filename,
    tts: parseOptionalBool(tts ?? req.query.tts),
    stream: parseOptionalBool(stream ?? req.query.stream),
    messages: parseMessagesField(messages),
    asrVendor,
  };
}

module.exports = { parseAudioRequest, guessMime };
