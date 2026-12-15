'use strict';

const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const { WebSocketServer } = require('ws');
const config = require('./src/config');
const registerRoutes = require('./src/routes');
const handleChatWebSocket = require('./src/websocket');

const app = express();
const server = http.createServer(app);

// =============================
// 中间件
// =============================

app.use(express.json({ limit: '10mb' }));

// CORS
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// 静态文件（网页）
const publicDir = path.join(__dirname, 'src', 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

// =============================
// REST API 路由
// =============================

registerRoutes(app);

// =============================
// 全局错误处理（必须放在路由之后）
// =============================

app.use((err, req, res, next) => {
  console.error(`[ERROR] ${req.method} ${req.url}:`, err.message);
  res.status(500).json({ error: err.message || '服务器内部错误' });
});

// =============================
// WebSocket
// =============================

const wss = new WebSocketServer({ server, path: '/ws/chat' });

wss.on('connection', (ws, req) => {
  console.log(`[WS] 新连接: ${req.socket.remoteAddress}`);
  handleChatWebSocket(ws, req);

  ws.on('close', () => {
    console.log(`[WS] 连接关闭: ${req.socket.remoteAddress}`);
  });

  ws.on('error', (err) => {
    console.error(`[WS] 连接错误:`, err.message);
  });
});

// =============================
// 健康检查
// =============================

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// =============================
// 启动
// =============================

server.listen(config.port, '0.0.0.0', () => {
  console.log(`\n  🚀 AI Server 已启动`);
  console.log(`  📡 地址: http://0.0.0.0:${config.port}`);
  console.log(`  🌐 网页: http://localhost:${config.port}`);
  console.log(`  🔌 WS:   ws://localhost:${config.port}/ws/chat`);
  console.log(`  📋 API:  POST /api/llm/chat`);
  console.log(`  📋 API:  POST /api/llm/voice-chat`);
  console.log(`  📋 API:  POST /api/asr`);
  console.log(`  📋 API:  GET  /api/vendors`);
  console.log(`  📋 API:  GET  /api/health\n`);

  // 检查各供应商配置
  for (const [name, cfg] of Object.entries(config.vendors)) {
    if (cfg.apiKey) {
      console.log(`  ✅ ${name}: 已配置 (model: ${cfg.model || cfg.endpointId})`);
    } else {
      console.log(`  ⚠️  ${name}: 未配置 API Key`);
    }
  }
  console.log('');
});
