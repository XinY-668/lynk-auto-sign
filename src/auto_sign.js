#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_SHARE_CONTENT_ID,
  formatDateTime,
  loadDotEnv,
  log,
  maskSecretInGitHubActions,
  now,
  parseBoolEnv,
} from './config.js';
import {
  buildShareUrl,
  getShareCode,
  lynkDoSign,
  lynkEnergy,
  lynkGrowth,
  lynkSignInfo,
  lynkTasks,
  shareCheck,
  shareLookup,
  shareReport,
} from './api.js';
import {
  clearCachedAt,
  getAccessToken,
  getCacheFile,
  persistRotatedRefreshToken,
} from './token.js';
import { pushText } from './notify.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isSuccessCode(code) {
  return ['200', 'success'].includes(String(code ?? ''));
}

function tailMask(str, len = 12) {
  if (!str) return '';
  return str.length > len ? `...${str.slice(-len)}` : str;
}

function formatSignedDelta(n) {
  return n >= 0 ? `+${n}` : `${n}`;
}

/**
 * 用 B 账号给主账号 shareCode 点击分享加能量体
 */
export async function doShareTask(shareClientToken, contentId, shareCode) {
  const result = {
    ok: false,
    lookup: '-',
    check: '-',
    report: '-',
    energy_delta: 0,
    msg: '',
  };

  // 点击前能量体
  const e0 = await lynkEnergy(shareClientToken);
  let energyBefore = 0;
  if (e0 && typeof e0 === 'object' && String(e0.code) === 'success') {
    energyBefore = Number(e0.data?.point || 0);
  }

  // 1. lookup 分享人 userId
  const r1 = await shareLookup(shareClientToken, shareCode);
  result.lookup = r1?.code ?? '?';

  // 2. check 接口
  const r2 = await shareCheck(shareClientToken, contentId, shareCode);
  result.check = r2?.code ?? '?';
  const checkMsg = r2?.message || '';

  // 3. report 接口
  const r3 = await shareReport(shareClientToken, contentId, shareCode);
  result.report = r3?.code ?? '?';
  const reportMsg = r3?.message || '';

  // 4. 等待 2 秒检查能量体变化
  await sleep(2000);
  const e1 = await lynkEnergy(shareClientToken);
  let energyAfter = 0;
  if (e1 && typeof e1 === 'object' && String(e1.code) === 'success') {
    energyAfter = Number(e1.data?.point || 0);
  }
  result.energy_delta = energyAfter - energyBefore;

  if (isSuccessCode(r3?.code) && result.energy_delta > 0) {
    result.ok = true;
    result.msg = `+${result.energy_delta} 能量体`;
  } else if (
    reportMsg.includes('已分享') ||
    reportMsg.includes('已领取') ||
    reportMsg.includes('今日已') ||
    reportMsg.includes('已结束')
  ) {
    result.ok = true;
    result.msg = `今日已分享 (${reportMsg})`;
  } else if (isSuccessCode(r3?.code)) {
    result.ok = true;
    result.msg = `report OK 但 Δ=${result.energy_delta} (${reportMsg || checkMsg})`;
  } else {
    result.msg = `report failed: code=${r3?.code} ${reportMsg}`;
  }

  return result;
}

/**
 * 主流程: 续 token -> 查账户与签到状态 -> 签到 -> 获取分享码 -> 可选 auto-share -> 推送
 */
export async function run({
  rt,
  deviceId,
  tokenBList = [],
  shareContentId = DEFAULT_SHARE_CONTENT_ID,
  autoShare = false,
  noCache = false,
  quiet = false,
  userLabel = '',
}) {
  maskSecretInGitHubActions(rt);
  for (const tb of tokenBList) maskSecretInGitHubActions(tb);

  log('INFO', '='.repeat(60));
  log('INFO', '领克 APP 自动签到 - Node.js / GitHub Actions 版');
  log('INFO', '='.repeat(60));
  log('INFO', `refreshToken: ${tailMask(rt)}`);
  log('INFO', `deviceId:     ${deviceId.slice(0, 20)}${deviceId.length > 20 ? '...' : ''}`);

  const mdLines = [];

  // 1. 获取 accessToken
  log('INFO', `[1/5] 获取 accessToken (${noCache ? '强制 refresh' : '优先缓存'})...`);
  const { accessToken, newRefreshToken, refreshExpireAt, source } = await getAccessToken(
    rt,
    deviceId,
    { force: noCache }
  );

  if (!accessToken) {
    const msg = String(source).startsWith('refresh_err') ? source : '未知错误';
    log('ERR', `获取 accessToken 失败: ${msg}`);
    await pushText('领克签到失败', `**❌ 续 token 失败**\n\n\`\`\`\n${msg}\n\`\`\``);
    return 2;
  }

  maskSecretInGitHubActions(accessToken);

  if (source === 'cache') {
    log('OK', 'accessToken: 缓存命中, 跳过 refresh');
  } else if (source === 'bare_access') {
    log('OK', 'accessToken: 降级使用裸 accessToken');
  } else {
    log('OK', 'accessToken: refresh 调用成功');
  }
  log('OK', `accessToken:  ${tailMask(accessToken)}`);

  // refreshToken 轮换处理
  let rotatedNotice = '';
  if (newRefreshToken && newRefreshToken !== rt) {
    const persistRes = persistRotatedRefreshToken(newRefreshToken);
    if (persistRes.ok) {
      log('OK', `refreshToken 已轮换, 自动回写成功 (${persistRes.mode}): ${persistRes.info}`);
      rotatedNotice = '已轮换 (已触发自动更新)';
    } else {
      log('WARN', '='.repeat(60));
      log('WARN', `refreshToken 已轮换, 自动回写失败: ${persistRes.info}`);
      if (process.env.GITHUB_ACTIONS !== 'true') {
        log('WARN', `请手动更新 LYNK_REFRESH_TOKEN=${newRefreshToken}`);
      } else {
        log('WARN', '请在 GitHub Secrets 中配置 GH_PAT 以启用自动回写, 或手动更新 LYNK_REFRESH_TOKEN');
      }
      log('WARN', '='.repeat(60));
      rotatedNotice = '已轮换 (请检查 Secret 更新状态)';
    }
  }

  let rtLeft = null;
  let rtExpireStr = '';
  if (refreshExpireAt instanceof Date && !Number.isNaN(refreshExpireAt.getTime())) {
    rtLeft = Math.floor((refreshExpireAt.getTime() - Date.now()) / 86_400_000);
    rtExpireStr = formatDateTime(refreshExpireAt, false);
    log('OK', `refreshToken: 剩 ${rtLeft} 天, 到期 ${rtExpireStr}`);
  }

  // 2. 查询账户信息 + 签到状态
  log('INFO', '[2/5] 查询账户信息 + 签到状态...');
  const info = await lynkSignInfo(accessToken);
  if (!isSuccessCode(info?.code)) {
    log('ERR', `查询签到状态失败: code=${info?.code}  message=${info?.message || ''}`);
    if (!quiet) {
      log('INFO', `  raw: ${JSON.stringify(info).slice(0, 300)}`);
    }
    await pushText(
      '领克签到失败',
      `**❌ 查询签到状态失败**\n\n\`\`\`\n${JSON.stringify(info).slice(0, 200)}\n\`\`\``
    );
    return 3;
  }

  const data = info.data || {};
  const signStatus = data.signStatus ?? data.todaySigned ?? data.status;
  const streak = data.continuousSignDays ?? data.serialDays ?? data.continueDays ?? 0;
  const signCard = data.signCardNumber ?? 0;
  log('OK', `签到状态: signStatus=${signStatus}  连续签到=${streak}天  补签卡=${signCard}张`);

  // 2b. 账户信息 (能量体 + 成长值)
  let energyPoint = '-';
  let energyIncome = '-';
  let growthName = '-';
  let growthValue = '-';

  const [energyResp, growthResp, tasksResp] = await Promise.all([
    lynkEnergy(accessToken),
    lynkGrowth(accessToken),
    lynkTasks(accessToken),
  ]);

  if (energyResp && typeof energyResp === 'object' && isSuccessCode(energyResp.code)) {
    const ed = energyResp.data || {};
    energyPoint = ed.point ?? '-';
    energyIncome = ed.incomePoint ?? '-';
  }

  if (growthResp && typeof growthResp === 'object' && isSuccessCode(growthResp.code)) {
    const lv = growthResp.data?.accountLevelVo || {};
    growthName = lv.name ?? '-';
    growthValue = lv.growth ?? '-';
  }
  log(
    'OK',
    `账户: 能量体=${energyPoint}  累计获得=${energyIncome}  等级=${growthName}  成长值=${growthValue}`
  );

  // 2c. 签到任务进度
  const taskProgress = [];
  if (tasksResp && typeof tasksResp === 'object' && isSuccessCode(tasksResp.code)) {
    for (const t of tasksResp.data || []) {
      const tname = t.taskName || '?';
      const tproc = t.taskProcess ?? '?';
      const treward =
        Array.isArray(t.rewardContent) && t.rewardContent.length > 0
          ? t.rewardContent.join(', ')
          : '无奖励字段';
      const m = String(tname).match(/(\d+)天/);
      let display = String(tproc);
      if (m && !Number.isNaN(Number(tproc))) {
        const total = Number(m[1]);
        display = `${total - Number(tproc)} / ${total}`;
      }
      taskProgress.push({ name: tname, display, reward: treward });
    }
    for (const tp of taskProgress) {
      log('OK', `任务: ${tp.name}: ${tp.display}  (${tp.reward})`);
    }
  }

  // 3. 执行签到
  log('INFO', '[3/5] 执行签到...');
  let signStatusStr = '';
  let reward = '';
  const alreadySigned = [1, true, '1', 'signed', 'already'].includes(signStatus);

  if (alreadySigned) {
    log('OK', '今日已签到, 无需重复');
    signStatusStr = '✅ 已签到';
    reward = '无新增';
  } else {
    const signResp = await lynkDoSign(accessToken);
    if (isSuccessCode(signResp?.code)) {
      log('OK', '签到成功!');
      signStatusStr = '✅ 签到成功';
      const d = signResp.data || {};
      const parts = [];
      if (d.rewardEnergyNumber) parts.push(`+${d.rewardEnergyNumber} 能量体`);
      if (d.rewardPointNumber) parts.push(`+${d.rewardPointNumber} Co积分`);
      if (d.rewardSignCardNumber) parts.push(`+${d.rewardSignCardNumber} 补签卡`);
      reward = parts.length > 0 ? parts.join(', ') : '无奖励字段';
      log('OK', `奖励: ${reward}`);
    } else {
      log('ERR', `签到失败: code=${signResp?.code}  message=${signResp?.message || ''}`);
      await pushText(
        '领克签到失败',
        `**❌ 签到接口失败**\n\n\`\`\`\n${JSON.stringify(signResp).slice(0, 200)}\n\`\`\``
      );
      return 4;
    }
  }

  mdLines.push(`**签到**: ${signStatusStr}`);
  mdLines.push(`**奖励**: ${reward}`);
  mdLines.push(`**连续**: ${streak} 天  /  补签卡: ${signCard} 张`);
  mdLines.push('');
  mdLines.push('**账户信息**:');
  mdLines.push(`- 积分余额: **${energyPoint}**  /  累计获得: **${energyIncome}**`);
  mdLines.push(`- 成长等级: **${growthName}**  /  成长值: **${growthValue}**`);

  if (taskProgress.length > 0) {
    mdLines.push('');
    mdLines.push('**签到任务进度**:');
    for (const tp of taskProgress) {
      mdLines.push(`- ${tp.name}: \`${tp.display}\`  (${tp.reward})`);
    }
  }

  // 4. 拿 shareCode
  log('INFO', '[4/5] 拿 shareCode...');
  let shareCode = null;
  const scResp = await getShareCode(accessToken);
  if (scResp && typeof scResp === 'object' && String(scResp.code) === 'success') {
    const scData = scResp.data;
    if (typeof scData === 'string' && /^[A-Fa-f0-9]{32,}$/.test(scData)) {
      shareCode = scData;
    }
  }
  if (shareCode) {
    log('OK', `shareCode:  ${tailMask(shareCode)}  (完整 ${shareCode.length} hex)`);
  } else {
    log('ERR', `拿不到 shareCode: ${scResp?.code ?? '?'}  ${scResp?.message || ''}`);
  }

  // 5. auto-share: B 账号点击刷积分 (可选)
  const shareResults = [];
  if (autoShare && tokenBList.length > 0 && shareCode) {
    log('INFO', '[5/5] auto-share: B 账号刷分享积分...');
    log('INFO', `  contentId: ${shareContentId}  clicker 数: ${tokenBList.length}`);
    for (let i = 0; i < tokenBList.length; i++) {
      const idx = i + 1;
      const tb = tokenBList[i];
      log('INFO', `  --- B${idx}: refresh & click ---`);
      const tbRes = await getAccessToken(tb, deviceId);
      if (!tbRes.accessToken) {
        log('ERR', `  B${idx} 拿不到 accessToken  (source=${tbRes.source})`);
        log('ERR', '     → 这个 B token 已失效/无效, 请在领克 app 里重新抓一个');
        shareResults.push({
          idx,
          ok: false,
          msg: `❌ token 无效 (${tbRes.source})`,
          energy_delta: 0,
        });
        continue;
      }
      maskSecretInGitHubActions(tbRes.accessToken);
      log('OK', `  B${idx} accessToken (${tbRes.source})`);
      const res = await doShareTask(tbRes.accessToken, shareContentId, shareCode);
      res.idx = idx;
      shareResults.push(res);
      const mark = res.ok ? '✅' : '❌';
      log(
        res.ok ? 'OK' : 'ERR',
        `  B${idx} 分享 ${mark}  ${res.msg}  (Δ能量体 ${formatSignedDelta(res.energy_delta)})`
      );
    }

    mdLines.push('');
    mdLines.push(
      `**auto-share** (contentId \`${shareContentId.slice(-12)}\`, ${shareResults.length} 个 B 账号):`
    );
    for (const r of shareResults) {
      const mark = r.ok ? '✅' : '❌';
      mdLines.push(
        `- ${mark} B${r.idx}: ${r.msg}  (Δ能量体 \`${formatSignedDelta(r.energy_delta)}\`)`
      );
    }
  } else if (autoShare && tokenBList.length === 0) {
    log('INFO', '[5/5] auto-share 未启用 (未配 LYNK_TOKEN_B)');
  }

  // 6. 构造 H5 分享链接
  let shareUrl = '';
  if (shareCode) {
    shareUrl = buildShareUrl(shareContentId, shareCode);
    log('OK', '');
    log('OK', '━'.repeat(60));
    log('OK', '📤 分享链接 (复制到微信/朋友圈, 别人点击你得 5 能量体):');
    log('OK', shareUrl);
    log('OK', '━'.repeat(60));
  }

  if (shareUrl) {
    mdLines.push('');
    mdLines.push('**📤 分享链接** (复制到微信发, 别人点击你 +5 能量体):');
    mdLines.push('');
    mdLines.push(`[👉 点击领取 +5 能量体](${shareUrl})`);
  }

  // 汇总顶部元信息
  const headerLines = [`**时间**: \`${now()}\``];
  if (userLabel) headerLines.push(`**用户标识**: \`${userLabel}\``);
  headerLines.push(
    `**accessToken**: ${
      source === 'cache' ? '缓存命中' : source === 'bare_access' ? '裸 token 降级' : '本次 refresh'
    }`
  );
  mdLines.unshift(...headerLines);

  if (rtLeft !== null || rotatedNotice) {
    mdLines.push('');
    const parts = [];
    if (rtLeft !== null) parts.push(`剩 **${rtLeft}** 天 (到期 \`${rtExpireStr}\`)`);
    if (rotatedNotice) parts.push(rotatedNotice);
    mdLines.push(`**refreshToken**: ${parts.join(' | ')}`);
  }

  const title = signStatusStr.includes('成功') ? '领克签到成功' : '领克签到 (已签)';
  const mdText = mdLines.join('\n');

  const pushRes = await pushText(title, mdText);
  log('INFO', `[推送] ${pushRes}`);
  log('OK', '全部完成');
  return 0;
}

function printHelp() {
  console.log(`领克 APP 自动签到 (Node.js / GitHub Actions 版)

用法:
  node src/auto_sign.js [选项]

选项:
  --token <token>         主账号 refreshToken (覆盖 LYNK_REFRESH_TOKEN)
  --device-id <id>        设备 ID (覆盖 LYNK_DEVICE_ID)
  --token-b <tokens>      B 账号 refreshToken 列表, 逗号分隔 (覆盖 LYNK_TOKEN_B)
  --content-id <id>       分享文章 ID (覆盖 LYNK_SHARE_CONTENT_ID)
  --user-label <label>    展示用用户标识 (覆盖 LYNK_USER_LABEL)
  --auto-share            启用自动分享刷积分任务
  --no-cache              忽略 accessToken 缓存, 强制 refresh
  --clear-cache           清空 accessToken 缓存后退出
  --quiet                 静默模式, 不打印原始响应
  -h, --help              显示此帮助信息

常用环境变量:
  LYNK_REFRESH_TOKEN      主账号 refreshToken (必填)
  LYNK_DEVICE_ID          设备 ID (必填)
  LYNK_AUTO_SHARE         true/1 启用自动分享
  LYNK_TOKEN_B            B 账号 refreshToken (逗号分隔)
  PUSH_WECOM_WEBHOOK      企业微信 Webhook (其余渠道见 .env.example)`);
}

export async function main(argv = process.argv.slice(2)) {
  loadDotEnv();

  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        token: { type: 'string' },
        'device-id': { type: 'string' },
        'token-b': { type: 'string' },
        'content-id': { type: 'string' },
        'user-label': { type: 'string' },
        'auto-share': { type: 'boolean', default: false },
        'no-cache': { type: 'boolean', default: false },
        'clear-cache': { type: 'boolean', default: false },
        quiet: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
      allowPositionals: false,
    }));
  } catch (err) {
    log('ERR', `参数解析错误: ${err?.message || err}`);
    printHelp();
    return 1;
  }

  if (values.help) {
    printHelp();
    return 0;
  }

  if (values['clear-cache']) {
    clearCachedAt();
    log('OK', `accessToken 缓存已清空: ${getCacheFile()}`);
    return 0;
  }

  const rt = (values.token || process.env.LYNK_REFRESH_TOKEN || '').trim();
  const deviceId = (values['device-id'] || process.env.LYNK_DEVICE_ID || '').trim();

  if (!rt || rt === 'bearer<your-refresh-token>') {
    log('ERR', '未配置 refreshToken');
    log('ERR', '1) 在 GitHub Secrets 或 .env 中设置 LYNK_REFRESH_TOKEN, 或');
    log('ERR', '2) 通过 --token 参数传入');
    return 1;
  }

  if (!deviceId) {
    log('ERR', '未配置 deviceId');
    log('ERR', '1) 在 GitHub Secrets 或 .env 中设置 LYNK_DEVICE_ID, 或');
    log('ERR', '2) 通过 --device-id 参数传入');
    return 1;
  }

  const tokenBRaw = values['token-b'] || process.env.LYNK_TOKEN_B || '';
  const tokenBList = tokenBRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const shareContentId = (
    values['content-id'] ||
    process.env.LYNK_SHARE_CONTENT_ID ||
    DEFAULT_SHARE_CONTENT_ID
  ).trim();

  const autoShare =
    Boolean(values['auto-share']) || parseBoolEnv(process.env.LYNK_AUTO_SHARE, false);
  const noCache = Boolean(values['no-cache']);
  const userLabel = (values['user-label'] || process.env.LYNK_USER_LABEL || '').trim();

  if (noCache) {
    clearCachedAt(rt, deviceId);
  }

  try {
    return await run({
      rt,
      deviceId,
      tokenBList,
      shareContentId,
      autoShare,
      noCache,
      quiet: Boolean(values.quiet),
      userLabel,
    });
  } catch (err) {
    const stack = err?.stack || String(err);
    log('ERR', `未捕获异常: ${err?.message || err}`);
    log('ERR', stack);
    await pushText('领克签到异常', `**❌ 脚本崩溃**\n\n\`\`\`\n${stack.slice(0, 600)}\n\`\`\``);
    return 99;
  }
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  main().then((code) => process.exit(code));
}
