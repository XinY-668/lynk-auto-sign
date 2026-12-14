import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APP_CODE,
  REFRESH_URL,
  REQUEST_TIMEOUT_MS,
  log,
  maskSecretInGitHubActions,
  parseExpiry,
} from './config.js';
import { lynkSignInfo } from './api.js';
import { encodeQueryParams } from './signer.js';

export const ROTATED_TOKEN_FILE = path.resolve(process.cwd(), '.new_refresh_token');

function makeCacheKey(rt, deviceId) {
  return createHash('sha256').update(`${rt}::${deviceId}`).digest('hex').slice(0, 16);
}

export function getCacheFile() {
  const custom = (process.env.LYNK_CACHE_FILE || '').trim();
  const candidates = [
    custom,
    path.resolve(process.cwd(), '.cache', 'lynk_access_token.json'),
    path.join(os.tmpdir(), 'lynk_access_token.json'),
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      return p;
    } catch {
      continue;
    }
  }
  return path.join(os.tmpdir(), 'lynk_access_token.json');
}

function readCacheStore(cachePath) {
  if (!fs.existsSync(cachePath)) return { entries: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
    if (raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object') {
      return raw;
    }
    return { entries: {} };
  } catch {
    return { entries: {} };
  }
}

export function loadCachedAt(rt, deviceId) {
  const cachePath = getCacheFile();
  const store = readCacheStore(cachePath);
  const key = makeCacheKey(rt, deviceId);
  const entry = store.entries[key];
  if (!entry) return null;

  if (entry.refresh_token !== rt || entry.device_id !== deviceId) return null;
  const expAt = parseExpiry(entry.expire_at);
  if (!expAt) return null;
  if (Date.now() >= expAt.getTime() - 60_000) return null;

  return entry;
}

export function saveCachedAt(rt, deviceId, accessToken, expireAt, newRt = null, refreshExpireAt = null) {
  const cachePath = getCacheFile();
  try {
    const store = readCacheStore(cachePath);
    const key = makeCacheKey(rt, deviceId);
    const entry = {
      refresh_token: rt,
      device_id: deviceId,
      access_token: accessToken,
      expire_at: expireAt instanceof Date ? expireAt.toISOString() : expireAt,
      saved_at: new Date().toISOString(),
    };
    if (newRt) entry.refresh_token_new = newRt;
    if (refreshExpireAt) {
      entry.refresh_expire_at =
        refreshExpireAt instanceof Date ? refreshExpireAt.toISOString() : refreshExpireAt;
    }

    store.entries[key] = entry;
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(store, null, 2), 'utf-8');
    try {
      fs.chmodSync(cachePath, 0o600);
    } catch {
      // Windows 忽略 chmod
    }
    return cachePath;
  } catch {
    return null;
  }
}

export function clearCachedAt(rt = null, deviceId = null) {
  const cachePath = getCacheFile();
  try {
    if (!fs.existsSync(cachePath)) return;
    if (rt && deviceId) {
      const store = readCacheStore(cachePath);
      delete store.entries[makeCacheKey(rt, deviceId)];
      fs.writeFileSync(cachePath, JSON.stringify(store, null, 2), 'utf-8');
    } else {
      fs.rmSync(cachePath, { force: true });
    }
  } catch {
    // ignore
  }
}

/**
 * 调用领克 OAuth refresh 接口换取 accessToken + 新 refreshToken
 */
export async function refreshLynkToken(rt, deviceId) {
  const headers = {
    Authorization: `APPCODE ${APP_CODE}`,
    accept: 'application/json',
    'content-type': 'application/json; charset=UTF-8',
    publicplatform: 'iOS',
    'user-agent': 'CA_iOS_SDK_2.0',
    token: '',
    gl_dev_id: deviceId,
    appversioncode: '4.2.0',
    appversionname: '40200106',
    gl_app_version: '4.2.0',
    gl_app_build: '40200106',
    'x-ca-version': '1',
  };

  const params = {
    refreshToken: rt,
    deviceId,
    deviceType: 'IOS',
    appVersion: '4.2.0',
  };

  try {
    const url = `${REFRESH_URL}?${encodeQueryParams(params)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { result: null, err: `refresh HTTP ${res.status}` };
    }

    const data = await res.json();
    if (data?.code !== 'success') {
      return { result: null, err: `refresh 失败: ${data?.message || JSON.stringify(data)}` };
    }

    const dto = data?.data?.centerTokenDto || {};
    return {
      result: {
        accessToken: dto.token,
        refreshToken: dto.refreshToken,
        expireAt: dto.expireAt,
        refreshExpireAt: dto.refreshExpireAt,
      },
      err: null,
    };
  } catch (err) {
    return { result: null, err: `refresh 异常: ${err?.name || 'Error'}: ${err?.message || err}` };
  }
}

/**
 * 智能获取 accessToken (缓存 -> refresh -> bare_access 降级)
 */
export async function getAccessToken(rtOrAt, deviceId, { force = false } = {}) {
  if (!force) {
    const cached = loadCachedAt(rtOrAt, deviceId);
    if (cached?.access_token) {
      return {
        accessToken: cached.access_token,
        newRefreshToken: cached.refresh_token_new || null,
        refreshExpireAt: parseExpiry(cached.refresh_expire_at),
        source: 'cache',
      };
    }
  }

  // Step 2: 尝试 refresh 接口
  const { result, err } = await refreshLynkToken(rtOrAt, deviceId);
  if (result?.accessToken) {
    const accessToken = result.accessToken;
    const newRt = result.refreshToken || rtOrAt;
    const expireAt = parseExpiry(result.expireAt);
    const refreshExpireAt = parseExpiry(result.refreshExpireAt);
    saveCachedAt(rtOrAt, deviceId, accessToken, expireAt, newRt, refreshExpireAt);
    return {
      accessToken,
      newRefreshToken: newRt,
      refreshExpireAt,
      source: 'refresh',
    };
  }

  // Step 3: 降级尝试直接当作 accessToken
  const test = await lynkSignInfo(rtOrAt);
  if (['200', 'success'].includes(String(test?.code))) {
    const expireShort = new Date(Date.now() + 8 * 60 * 1000);
    saveCachedAt(rtOrAt, deviceId, rtOrAt, expireShort, null, null);
    log('OK', '  ⚠ 降级: token 不是 refreshToken, 当作 accessToken 直接用 (短时有效)');
    return {
      accessToken: rtOrAt,
      newRefreshToken: null,
      refreshExpireAt: null,
      source: 'bare_access',
    };
  }

  clearCachedAt(rtOrAt, deviceId);
  return {
    accessToken: null,
    newRefreshToken: null,
    refreshExpireAt: null,
    source: `refresh_err: ${err}; bare_access 也无效: ${test?.code} ${test?.message || ''}`,
  };
}

/**
 * 持久化轮换后的 refreshToken:
 * - 在 GitHub Actions 中写入临时文件 .new_refresh_token 并设置 GITHUB_OUTPUT, 供后续步骤调用 gh secret set
 * - 在本地如果存在 .env 文件, 自动更新 LYNK_REFRESH_TOKEN
 */
export function persistRotatedRefreshToken(newRt) {
  maskSecretInGitHubActions(newRt);

  // 1. GitHub Actions 模式
  if (process.env.GITHUB_ACTIONS === 'true') {
    try {
      fs.writeFileSync(ROTATED_TOKEN_FILE, newRt, { encoding: 'utf-8', mode: 0o600 });
      if (process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'refresh_token_rotated=true\n', 'utf-8');
      }
      return { ok: true, mode: 'github_actions', info: '已交由 GitHub Actions 后续步骤更新 Secret' };
    } catch (err) {
      return { ok: false, mode: 'github_actions', info: err?.message || String(err) };
    }
  }

  // 2. 本地 .env 模式
  const envFile = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envFile)) {
    return { ok: false, mode: 'local', info: '未找到本地 .env 文件, 请手动更新环境变量 LYNK_REFRESH_TOKEN' };
  }

  try {
    let content = fs.readFileSync(envFile, 'utf-8');
    const pattern = /^(export\s+)?LYNK_REFRESH_TOKEN=.*$/m;
    const replacement = `LYNK_REFRESH_TOKEN="${newRt}"`;
    if (pattern.test(content)) {
      content = content.replace(pattern, replacement);
    } else {
      if (content.length > 0 && !content.endsWith('\n')) content += '\n';
      content += `${replacement}\n`;
    }
    fs.writeFileSync(envFile, content, 'utf-8');
    return { ok: true, mode: 'local', info: envFile };
  } catch (err) {
    return { ok: false, mode: 'local', info: err?.message || String(err) };
  }
}
