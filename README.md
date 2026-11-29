# VSpace

团队自部署的需求协作空间，以 Topic、需求、任务、想法、标签、评论和决策组织工作；网页、REST、MCP 和 CLI 使用同一领域层。状态和排期变更写入结构化系统评论，评论事件通过 outbox 异步通知飞书，通知故障不阻塞业务写入。需求见 [spec](spec/01-overview.md)。

## 本地开发

需要 Node.js 22 或更新版本和 pnpm 10。默认 SQLite，安装后启动时自动执行迁移：

```sh
pnpm install
AUTH_DEV_LOGIN=true pnpm dev
# 可选：创建虚构示例数据
pnpm db:seed
```

访问 http://localhost:8787。开发登录只允许非生产环境，生产环境禁止开启。前端单独开发可运行 `pnpm --filter @vspace/web dev`，Vite 代理 API；完整校验运行 `pnpm typecheck && pnpm test && pnpm build`。生产构建的静态网页由服务端提供。

## 配置与飞书

仅在本机 `.env.local` 放置配置和凭证，变量名称及说明见 [.env.example](.env.example)，文件已被忽略。默认数据库为项目根目录的 SQLite；切换 PostgreSQL 时设置 `DB_PROVIDER=postgresql` 和 `DATABASE_URL`，执行 `pnpm db:migrate` 重新生成对应客户端并应用迁移。`PUBLIC_URL` 是外部可访问的服务地址。未设置飞书凭证时通知使用空适配器；`NOTIFICATIONS_ENABLED=false` 可关闭 worker。通知按评论规则计算接收人，发送失败按指数退避重试，已成功的接收人不会重复处理。飞书请求使用持久的消息幂等标识；崩溃时最终效果仍受飞书幂等有效期和服务可用性限制。

在飞书开放平台创建自建应用并发布到目标企业，启用机器人，配置网页重定向 URL 为 `PUBLIC_URL/auth/feishu/callback`（本地默认 `http://localhost:8787/auth/feishu/callback`），并开通用户身份信息和以应用身份发送消息所需权限（`contact:user.base:readonly`、`im:message:send_as_bot`；具体授权界面与接口要求以飞书平台为准）。机器人需加入接收通知的群。将应用 ID 和密钥填入 `.env.local`，可设置 `FEISHU_TENANT_KEY` 限定企业；未设置时首次成功登录者的企业成为团队，初始化时应由团队成员登录。

## MCP、CLI 与 Skill

MCP Streamable HTTP 地址为 `PUBLIC_URL/mcp`，支持 OAuth 2.1 动态注册和 PKCE；客户端在浏览器使用飞书登录并授权。也支持个人 bearer token；授权服务器和资源元数据分别在 `/.well-known/oauth-authorization-server` 和 `/.well-known/oauth-protected-resource/mcp`。Agent 使用指南可从服务的 `/skill/SKILL.md` 下载，或查看 [Skill](packages/skill/SKILL.md)。

```sh
pnpm --filter @vspace/cli build
npm install -g ./apps/cli
vspace --server https://你的服务地址 login
vspace reqs list --filter topicId=无 --json
vspace tasks update <id> --data '{"status":"进行中"}'
```

设备码登录后在浏览器确认。CLI 配置保存在 `~/.config/vspace/`；网页「我的」可查看和吊销个人 token。更多命令用 `vspace --help` 查看。

## Docker Compose 部署

将 `.env.local` 填好：`POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_DB` 与 `DATABASE_URL` 需匹配，数据库主机使用 `postgres`；同时配置 `PUBLIC_URL` 和飞书凭证。凭证仅放 `.env.local`，不要提交。执行：

```sh
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml logs -f app
```

应用等待 PostgreSQL 健康后启动，启动时执行版本化迁移；数据库数据保存在 Compose volume。外网部署应在反向代理配置 HTTPS 和回调地址。镜像中仅运行一个应用进程，部署多个副本时消息请求依赖飞书幂等能力，需关注重试及租约超时。

## 目录

`packages/core` 领域层及 Prisma schema/迁移；`apps/server` REST、鉴权、MCP、通知；`apps/web` 网页；`apps/cli` 命令行；`packages/skill` Agent 指南；`deploy` 部署文件。

## 已知限制

个人时区和通知偏好尚未实现；页面和接口仍有与 spec 的功能差距，使用前应结合实际需求验收。飞书 OAuth 需要在应用后台完成权限和回调配置。

[MIT License](LICENSE)
