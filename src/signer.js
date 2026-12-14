import { createHmac, randomUUID } from 'node:crypto';
import { CA_KEY, CA_SECRET, SIG_HDRS } from './config.js';

/**
 * 等价于 Python urllib.parse.quote(str, safe="")
 */
export function percentEncode(str) {
  return encodeURIComponent(String(str)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * 等价于 Python urllib.parse.urlencode(sorted(params.items()))
 */
export function encodeQueryParams(params) {
  if (!params || typeof params !== 'object') return '';
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null);
  if (entries.length === 0) return '';
  return entries
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${percentEncode(k).replace(/%20/g, '+')}=${percentEncode(v).replace(/%20/g, '+')}`)
    .join('&');
}

export function genNonce() {
  return randomUUID().toUpperCase();
}

/**
 * 构造网关 HmacSHA256 签名请求头 (严格对齐原 Python build_sig)
 */
export function buildSig(method, reqPath, params = null, options = {}) {
  const ts = String(options.timestamp ?? Date.now());
  const nonce = options.nonce ?? genNonce();

  // 签名头按固定字典序排列, 与原 Python dict 插入顺序一致
  const sh = {
    'X-Ca-Key': CA_KEY,
    'X-Ca-Nonce': nonce,
    'X-Ca-Signature-Method': 'HmacSHA256',
    'X-Ca-Timestamp': ts,
  };

  let url = reqPath;
  if (params) {
    const q = encodeQueryParams(params);
    if (q) url = `${reqPath}?${q}`;
  }

  const parts = [method.toUpperCase(), '*/*', '', 'application/json', ''];
  for (const [k, v] of Object.entries(sh)) {
    parts.push(`${k}:${v}`);
  }
  parts.push(url);

  const stringToSign = parts.join('\n');
  const sig = createHmac('sha256', CA_SECRET).update(stringToSign, 'utf8').digest('base64');

  return {
    ...sh,
    'X-Ca-Signature-Headers': SIG_HDRS,
    'X-Ca-Signature': sig,
    Accept: '*/*',
  };
}
