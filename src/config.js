import fs from 'node:fs';
import path from 'node:path';

export const API_BASE = 'https://app-api-gw-toc.lynkco.com';
export const OAUTH_BASE = 'https://app-services.lynkco.com.cn';
export const REFRESH_URL = `${OAUTH_BASE}/auth/login/refresh`;

export const CA_KEY = '204644386';
export const CA_SECRET = 'QCl7udM3PB9cOIOwquwPglikFQnzJRsX';
export const SIG_HDRS = 'X-Ca-Key,X-Ca-Timestamp,X-Ca-Nonce,X-Ca-Signature-Method';

export const ENDPOINTS = {
  SIGN: '/up/api/v1/user/sign',
  SIGN_INFO: '/up/api/v1/userReward/getContinueDaysAndSignCard',
  ENERGY: '/app/energy/myEnergy',
  TASKS: '/up/api/v1/userReward/getTaskList',
  GROWTH: '/app/energy/my/growth',
  SHARE_CHECK: '/app/v1/task/shareContentContectCheck',
  SHARE_REPORT: '/app/v1/task/shareContentContectReporting',
  SHARE_LOOKUP: '/app/v1/task/shareCodeToUserId',
  GET_SHARE_CODE: '/app/v1/task/getShareCode',
};

export const SHARE_URL_TEMPLATE =
  'https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html?id={cid}&isShare={is_share}&shareCode={code}';

export const APP_CODE = '3fa3314998bd4195a9fe2df3e85e6a12';
export const DEFAULT_SHARE_CONTENT_ID = '2072260486405246976';
export const REQUEST_TIMEOUT_MS = 20_000;
export const PUSH_TIMEOUT_MS = 10_000;

/**
 * 轻量加载本地 .env 文件 (零依赖, 不覆盖已存在的环境变量)
 */
export function loadDotEnv(envPath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envPath)) return false;
  try {
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (key && (process.env[key] === undefined || process.env[key] === '')) {
        process.env[key] = val;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 以北京时间 (UTC+8) 格式化日期时间: YYYY-MM-DD HH:mm:ss
 */
export function formatDateTime(date = new Date(), withSeconds = true) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  // 转为 UTC+8 时间戳再读取 UTC 分量, 避免运行环境缺少 ICU 或时区为 UTC 时偏差
  const bj = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
  return withSeconds ? `${base}:${pad(bj.getUTCSeconds())}` : base;
}

export function now() {
  return formatDateTime(new Date(), true);
}

export function log(level, msg) {
  const icons = { INFO: '[INFO]', OK: '[OK]', WARN: '[!]', ERR: '[X]' };
  const icon = icons[level] || '[INFO]';
  console.log(`[${now()}] ${icon} ${msg}`);
}

/**
 * 解析过期时间戳或 ISO/本地时间字符串, 统一返回 Date 对象或 null
 */
export function parseExpiry(tsVal) {
  if (tsVal === null || tsVal === undefined || tsVal === '') return null;
  try {
    if (typeof tsVal === 'number' && Number.isFinite(tsVal)) {
      const ms = tsVal > 1e12 ? tsVal : tsVal * 1000;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof tsVal === 'string') {
      const trimmed = tsVal.trim();
      if (!trimmed) return null;
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        const ms = num > 1e12 ? num : num * 1000;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : d;
      }
      // 无时区信息的字符串按北京时间 (+08:00) 处理, 与原 Python 逻辑一致
      const hasTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
      const normalized = trimmed.replace(' ', 'T') + (hasTz ? '' : '+08:00');
      const d = new Date(normalized);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  } catch {
    return null;
  }
  return null;
}

export function parseBoolEnv(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(val).trim().toLowerCase());
}

export function maskSecretInGitHubActions(value) {
  if (process.env.GITHUB_ACTIONS === 'true' && value) {
    console.log(`::add-mask::${value}`);
  }
}
