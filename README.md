# 领克 APP 自动签到 (Node.js + GitHub Actions)

基于原 Python 青龙版脚本迁移的 **零第三方依赖 Node.js (Node >= 20)** 版本，原生支持 **GitHub Actions** 定时自动运行、Summary 报告展示与 `refreshToken` 轮换自动回写。

> **费用与依赖说明**
> - **不需要您开通或付费任何阿里云服务**：代码中 `HmacSHA256` 签名仅使用 Node.js 内置 `crypto` 在本地计算请求头，用于对接领克官方 APP 后端网关，不涉及个人阿里云账号。
> - **GitHub Actions 免费运行**：公开仓库完全免费；私有仓库每月有 2000 分钟免费额度，本脚本每日执行仅需约 10~20 秒。

---

## 功能特性

- **零第三方依赖**：仅使用 Node.js 20+ 内置 `fetch` / `crypto` / `util.parseArgs`，无需 `npm install`。
- **三级 Token 获取策略**：`accessToken` 缓存命中 → `refreshToken` 刷新 → 裸 `accessToken` 降级探活。
- **自动回写轮换 Token**：当领克后端返回新 `refreshToken` 时，GitHub Actions 可自动更新仓库 Secret（配置 `GH_PAT` 后生效）；本地运行时自动更新 `.env`。
- **完整业务能力**：查询签到状态、执行每日签到、能量体/成长值/连续任务进度统计、生成 H5 分享链接、可选 B 账号 `auto-share` 自动刷分享能量体。
- **多渠道通知 + Actions Summary**：支持企业微信、钉钉、飞书、Telegram、Server酱、PushPlus、Bark，同时自动输出到 GitHub Actions 页面摘要。

---

## GitHub Actions 部署步骤

### 1. 创建仓库并推送代码

建议将本项目推送到你自己的 **Private（私有）仓库**（虽然敏感信息全部通过 Secrets 注入，但私有仓库更安心）。

### 2. 配置 Repository Secrets

在仓库页面进入 **Settings → Secrets and variables → Actions → Secrets**，点击 **New repository secret** 添加：

| Secret 名称 | 是否必填 | 说明 |
| :--- | :---: | :--- |
| `LYNK_REFRESH_TOKEN` | **必填** | 主账号 `refreshToken`（28 天有效，形如 `bearer<uuid>`，从领克 APP 抓包获取） |
| `LYNK_DEVICE_ID` | **必填** | 设备 ID（抓包登录请求中的 `deviceId` 参数） |
| `GH_PAT` | 推荐 | GitHub Fine-grained PAT（仅授予本仓库 `Secrets: Read and write` 权限），用于 `refreshToken` 轮换时自动回写 `LYNK_REFRESH_TOKEN` |
| `LYNK_TOKEN_B` | 可选 | B 账号 `refreshToken`，多个用英文逗号分隔（开启自动分享时必填） |
| `PUSH_WECOM_WEBHOOK` | 可选 | 企业微信机器人 Webhook |
| `PUSH_DINGTALK_WEBHOOK` | 可选 | 钉钉机器人 Webhook |
| `PUSH_FEISHU_WEBHOOK` | 可选 | 飞书机器人 Webhook |
| `PUSH_TG_BOT_TOKEN` | 可选 | Telegram Bot Token |
| `PUSH_TG_CHAT_ID` | 可选 | Telegram Chat ID |
| `PUSH_SERVERCHAN_KEY` | 可选 | Server酱 SendKey |
| `PUSH_PUSHPLUS_TOKEN` | 可选 | PushPlus Token |
| `PUSH_BARK_URL` | 可选 | Bark 推送 URL |

### 3. 可选 Repository Variables

在 **Settings → Secrets and variables → Actions → Variables** 中可按需配置非敏感开关：

| Variable 名称 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `LYNK_AUTO_SHARE` | `false` | 设为 `true` 开启 B 账号自动分享刷能量体 |
| `LYNK_SHARE_CONTENT_ID` | `2072260486405246976` | 分享文章 ID |
| `LYNK_USER_LABEL` | *(空)* | 推送通知中的账号展示标识 |

### 4. 手动测试运行

进入仓库 **Actions → 领克 APP 自动签到 → Run workflow**，即可立即触发一次测试，运行结束后可在该次执行的 **Summary** 页面和推送渠道查看签到报告。

定时任务默认配置在 `.github/workflows/auto-sign.yml`：
```yaml
schedule:
  - cron: '0 1 * * *' # UTC 01:00 = 北京时间每天 09:00
```

---

## 本地调试

要求 **Node.js >= 20**：

```bash
# 1. 复制环境变量模板并填入真实 token / deviceId
cp .env.example .env

# 2. 直接运行
npm start

# 3. 命令行参数覆盖 (查看完整参数)
node src/auto_sign.js --help

# 4. 运行单元测试
npm test
```

常用 CLI 选项：
- `--token <token>`：临时指定主账号 `refreshToken`
- `--device-id <id>`：临时指定设备 ID
- `--auto-share`：启用自动分享任务
- `--no-cache`：忽略本地缓存强制刷新 Token
- `--clear-cache`：清空本地缓存文件后退出
- `--quiet`：静默模式，不打印原始响应 JSON
