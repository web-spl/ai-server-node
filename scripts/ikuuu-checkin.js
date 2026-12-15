'use strict';

/**
 * iKuuu 独立签到脚本（与 ai-server 主服务解耦）
 *
 * 用法：
 *   node scripts/ikuuu-checkin.js
 *   npm run ikuuu:checkin
 *
 * 定时（每天 08:00 / 20:00）：
 *   npm run ikuuu:pm2
 *
 * 环境变量（写在项目根目录 .env）：
 *   IKUUU_COOKIE=完整 Cookie 一行
 *   IKUUU_HOST=ikuuu.top          （可选）
 *   IKUUU_TIMEOUT_MS=15000        （可选）
 */

const path = require('path');
const fs = require('fs');

// 优先加载项目根目录 .env
const rootEnv = path.join(__dirname, '..', '.env');
if (fs.existsSync(rootEnv)) {
  require('dotenv').config({ path: rootEnv });
} else {
  require('dotenv').config();
}

const HOST = (process.env.IKUUU_HOST || 'ikuuu.top').replace(/^https?:\/\//, '').replace(/\/$/, '');
const BASE_URL = `https://${HOST}`;
const COOKIE = (process.env.IKUUU_COOKIE || '').trim();
const TIMEOUT_MS = parseInt(process.env.IKUUU_TIMEOUT_MS, 10) || 15000;

function log(level, msg, extra) {
  const ts = new Date().toISOString();
  if (extra !== undefined) {
    console.log(`[${ts}] [${level}] ${msg}`, extra);
  } else {
    console.log(`[${ts}] [${level}] ${msg}`);
  }
}

function maskCookie(cookie) {
  return cookie
    .replace(/(key=)[^;]*/gi, '$1***')
    .replace(/(PHPSESSID=)[^;]*/gi, '$1***')
    .replace(/(email=)[^;]*/gi, '$1***');
}

function parseCookieMap(cookie) {
  const map = {};
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

function validateCookie(cookie) {
  if (!cookie) {
    return '未配置 IKUUU_COOKIE。请在项目根目录 .env 写入完整 Cookie。';
  }
  const map = parseCookieMap(cookie);
  const missing = ['uid', 'key'].filter((k) => !map[k]);
  if (missing.length) {
    return `Cookie 缺少关键字段: ${missing.join(', ')}。请复制浏览器里完整 Cookie（不要只复制 PHPSESSID）。`;
  }
  return null;
}

function checkExpireWarning(cookie) {
  const map = parseCookieMap(cookie);
  if (!map.expire_in) return;
  const expireMs = Number(map.expire_in) * 1000;
  if (!Number.isFinite(expireMs)) return;
  const remainDays = (expireMs - Date.now()) / 86400000;
  const expireIso = new Date(expireMs).toISOString();
  if (remainDays <= 0) {
    log('WARN', `Cookie 已过期（expire_in=${expireIso}），请重新登录后更新 IKUUU_COOKIE`);
  } else if (remainDays < 3) {
    log('WARN', `Cookie 即将过期，剩余约 ${remainDays.toFixed(1)} 天（${expireIso}）`);
  } else {
    log('INFO', `Cookie 有效期剩余约 ${remainDays.toFixed(1)} 天（至 ${expireIso}）`);
  }
}

async function checkin() {
  const err = validateCookie(COOKIE);
  if (err) {
    log('ERROR', err);
    process.exitCode = 1;
    return;
  }

  checkExpireWarning(COOKIE);
  log('INFO', `开始签到: ${BASE_URL}/user/checkin`);
  log('INFO', `Cookie(脱敏): ${maskCookie(COOKIE).slice(0, 180)}...`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetch(`${BASE_URL}/user/checkin`, {
      method: 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: `${BASE_URL}/user`,
        Origin: BASE_URL,
        Cookie: COOKIE,
        // 注意：不要设置 Content-Type，也不要带 body，否则可能 405
      },
    });

    const status = res.status;
    const text = await res.text();

    // 未登录时常见 302 到登录页
    if (status >= 300 && status < 400) {
      log('ERROR', `签到失败：HTTP ${status}，Cookie 可能已失效，请重新登录并更新 IKUUU_COOKIE`);
      process.exitCode = 2;
      return;
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      log('ERROR', `签到失败：响应非 JSON（HTTP ${status}）`, text.slice(0, 300));
      process.exitCode = 3;
      return;
    }

    const ret = data.ret;
    const msg = data.msg || '';

    // ret=1 成功发流量；ret=0 且文案含“签到”通常表示今日已签
    if (ret === 1) {
      log('OK', `签到成功: ${msg}`);
      return;
    }

    if (
      ret === 0 &&
      (/已签到|签到过|明日再来|already/i.test(msg) || msg.includes('似乎已经'))
    ) {
      log('OK', `今日已签到: ${msg}`);
      return;
    }

    log('ERROR', `签到失败: ret=${ret}, msg=${msg}`);
    process.exitCode = 4;
  } catch (e) {
    const reason = e && e.name === 'AbortError' ? `超时 ${TIMEOUT_MS}ms` : String(e && e.message ? e.message : e);
    log('ERROR', `签到请求异常: ${reason}`);
    process.exitCode = 5;
  } finally {
    clearTimeout(timer);
  }
}

checkin();
