import fs from 'node:fs';
import { PUSH_TIMEOUT_MS } from './config.js';
import { percentEncode } from './signer.js';

function mdToHtmlLinks(text) {
  return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function mdToServerChanHtml(text) {
  let html = mdToHtmlLinks(text);
  html = html.replace(/^#{1,6}\s*(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^\*\s*(.+)$/gm, '• $1<br>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  html = html.replace(/`(.+?)`/g, '<code>$1</code>');
  html = html.replace(/\n/g, '<br>');
  return html;
}

function mdToTelegramHtml(text) {
  const escaped = escapeHtml(text);
  return escaped
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function mdToFeishuPostContent(text) {
  return text.split('\n').map((line) => {
    const cleanLine = line
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`(.+?)`/g, '$1');

    const segments = [];
    const linkRe = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
    let lastIndex = 0;
    let match;

    while ((match = linkRe.exec(cleanLine)) !== null) {
      if (match.index > lastIndex) {
        segments.push({ tag: 'text', text: cleanLine.slice(lastIndex, match.index) });
      }
      segments.push({ tag: 'a', text: match[1], href: match[2] });
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < cleanLine.length || segments.length === 0) {
      segments.push({ tag: 'text', text: cleanLine.slice(lastIndex) });
    }
    return segments;
  });
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, text };
}

/**
 * 写入 GitHub Actions Step Summary (页面直接可视化展示)
 */
export function writeGitHubSummary(title, mdText) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return false;
  try {
    fs.appendFileSync(summaryPath, `## ${title}\n\n${mdText}\n\n`, 'utf-8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 多渠道推送 (企业微信 / 钉钉 / 飞书 / Telegram / Server酱 / PushPlus / Bark)
 */
export async function pushText(title, mdText) {
  writeGitHubSummary(title, mdText);

  const results = [];
  const htmlText = mdToHtmlLinks(mdText);
  const scHtml = mdToServerChanHtml(mdText);

  // 1. 企业微信
  const wecomUrl = (process.env.PUSH_WECOM_WEBHOOK || '').trim();
  if (wecomUrl) {
    try {
      let rawUrl = '';
      const m = mdText.match(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/);
      if (m) rawUrl = `\n\n📋 原始链接 (复制用): ${m[2]}`;
      const r = await postJson(wecomUrl, {
        msgtype: 'markdown',
        markdown: { content: `# ${title}\n\n${mdText}${rawUrl}` },
      });
      results.push(`企业微信: ${r.ok ? 'OK' : `X ${r.text.slice(0, 50)}`}`);
    } catch (err) {
      results.push(`企业微信: X ${err?.message || err}`);
    }
  }

  // 2. 钉钉
  const dingUrl = (process.env.PUSH_DINGTALK_WEBHOOK || '').trim();
  if (dingUrl) {
    try {
      const r = await postJson(dingUrl, {
        msgtype: 'markdown',
        markdown: { title, text: `# ${title}\n\n${htmlText}` },
      });
      results.push(`钉钉: ${r.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`钉钉: X ${err?.message || err}`);
    }
  }

  // 3. 飞书 (post 富文本, 支持可点击 a 标签)
  const feishuUrl = (process.env.PUSH_FEISHU_WEBHOOK || '').trim();
  if (feishuUrl) {
    try {
      const r = await postJson(feishuUrl, {
        msg_type: 'post',
        content: {
          post: {
            zh_cn: {
              title,
              content: mdToFeishuPostContent(mdText),
            },
          },
        },
      });
      results.push(`飞书: ${r.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`飞书: X ${err?.message || err}`);
    }
  }

  // 4. Telegram (HTML 模式, 稳定渲染加粗/代码/链接)
  const tgToken = (process.env.PUSH_TG_BOT_TOKEN || '').trim();
  const tgChat = (process.env.PUSH_TG_CHAT_ID || '').trim();
  if (tgToken && tgChat) {
    try {
      const full = `<b>${escapeHtml(title)}</b>\n\n${mdToTelegramHtml(mdText)}`;
      const r = await postJson(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        chat_id: tgChat,
        text: full,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      results.push(`Telegram: ${r.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`Telegram: X ${err?.message || err}`);
    }
  }

  // 5. Server酱
  const scKey = (process.env.PUSH_SERVERCHAN_KEY || '').trim();
  if (scKey) {
    try {
      const form = new URLSearchParams({ title, desp: scHtml });
      const res = await fetch(`https://sctapi.ftqq.com/${scKey}.send`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });
      results.push(`Server酱: ${res.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`Server酱: X ${err?.message || err}`);
    }
  }

  // 6. PushPlus
  const ppToken = (process.env.PUSH_PUSHPLUS_TOKEN || '').trim();
  if (ppToken) {
    try {
      const r = await postJson('https://www.pushplus.plus/send', {
        token: ppToken,
        title,
        content: mdText,
        template: 'markdown',
      });
      results.push(`PushPlus: ${r.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`PushPlus: X ${err?.message || err}`);
    }
  }

  // 7. Bark
  const barkUrl = (process.env.PUSH_BARK_URL || '').trim();
  if (barkUrl) {
    try {
      const sep = barkUrl.includes('?') ? '&' : '?';
      const url = `${barkUrl}${sep}title=${percentEncode(title)}&body=${percentEncode(mdText)}&markdown=1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
      results.push(`Bark: ${res.ok ? 'OK' : 'X'}`);
    } catch (err) {
      results.push(`Bark: X ${err?.message || err}`);
    }
  }

  return results.length > 0 ? results.join(' | ') : '(未配置推送渠道)';
}
