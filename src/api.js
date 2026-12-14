import {
  API_BASE,
  ENDPOINTS,
  REQUEST_TIMEOUT_MS,
  SHARE_URL_TEMPLATE,
} from './config.js';
import { buildSig, encodeQueryParams, percentEncode } from './signer.js';

/**
 * 通用领克业务网关请求
 */
export async function lynkCall(method, reqPath, token, { body = null, params = null } = {}) {
  const upperMethod = method.toUpperCase();
  const sig = buildSig(upperMethod, reqPath, params);
  const headers = {
    token,
    'content-type': 'application/json',
    ...sig,
  };

  let url = `${API_BASE}${reqPath}`;
  if (params) {
    const q = encodeQueryParams(params);
    if (q) url = `${url}?${q}`;
  }

  try {
    const init = {
      method: upperMethod,
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    };
    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      init.body = JSON.stringify(body ?? {});
    }

    const res = await fetch(url, init);
    const rawText = await res.text();
    try {
      return JSON.parse(rawText);
    } catch {
      return { code: res.status, raw: rawText.slice(0, 500) };
    }
  } catch (err) {
    return { code: 'EXCEPTION', message: err?.message || String(err) };
  }
}

export function lynkSignInfo(token) {
  return lynkCall('GET', ENDPOINTS.SIGN_INFO, token);
}

export function lynkDoSign(token) {
  return lynkCall('POST', ENDPOINTS.SIGN, token, { body: {} });
}

export function lynkEnergy(token) {
  return lynkCall('GET', ENDPOINTS.ENERGY, token);
}

export function lynkGrowth(token) {
  return lynkCall('GET', ENDPOINTS.GROWTH, token);
}

export function lynkTasks(token) {
  return lynkCall('GET', ENDPOINTS.TASKS, token);
}

export function getShareCode(token) {
  return lynkCall('GET', ENDPOINTS.GET_SHARE_CODE, token);
}

export function shareLookup(token, shareCode) {
  return lynkCall('POST', ENDPOINTS.SHARE_LOOKUP, token, {
    body: { shareCode },
  });
}

export function shareCheck(token, contentId, shareCode) {
  return lynkCall('POST', ENDPOINTS.SHARE_CHECK, token, {
    body: { contentId, shareCode },
  });
}

export function shareReport(token, contentId, shareCode) {
  return lynkCall('POST', ENDPOINTS.SHARE_REPORT, token, {
    body: { contentId, shareCode },
  });
}

/**
 * 构造 H5 分享链接 (微信 / QQ 等可直接点开)
 */
export function buildShareUrl(contentId, shareCode) {
  const isShareRaw = `lynkco://wx/?routeUrl=/pages/exploration/article/index.js?id=${contentId}`;
  const isShareEnc = percentEncode(isShareRaw);
  return SHARE_URL_TEMPLATE.replace('{cid}', String(contentId))
    .replace('{is_share}', isShareEnc)
    .replace('{code}', String(shareCode));
}
