# VSpace

团队自部署的需求协作空间。用 **Topic → 需求 → 任务** 组织正在做和要做的事，配合想法池、标签和评论。网页、MCP、命令行共用同一套领域逻辑；所有变更都会写成人能读懂的系统评论，并通过飞书通知相关的人。

需求与设计见 [spec](spec/01-overview.md)，页面说明见 [spec/03-pages.md](spec/03-pages.md)。

## 本地运行

需要 Node.js 22+ 和 pnpm 10。默认使用 SQLite（`data/vspace.sqlite`），启动时自动迁移。

```sh
pnpm install
pnpm db:seed          # 可选：写入示例团队数据
AUTH_DEV_LOGIN=true pnpm dev
```

打开 http://localhost:5173（前端开发服务器，接口代理到 8787），或先 `pnpm build` 再 `pnpm start` 后访问 http://localhost:8787。开发登录时输入任意用户名即可；示例数据里的成员是：周舟、林夏、许诺、陈默、沈清。

校验：

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

## 配置

把 [.env.example](.env.example) 复制为 `.env.local` 填写（该文件不会提交）。

- `PUBLIC_URL`：服务对外地址。
- `SESSION_SECRET`：生产环境必填。
- 数据库：默认 SQLite；切换 PostgreSQL 设置 `DB_PROVIDER=postgresql` 和 `DATABASE_URL`，再执行 `pnpm db:migrate`。

### 飞书

在飞书开放平台创建自建应用，填写 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`，并在「安全设置 → 重定向 URL」添加：

```
<PUBLIC_URL>/auth/feishu/callback
```

本地即 `http://localhost:8787/auth/feishu/callback`。应用需要开启机器人能力以发送通知。未配置飞书时登录按钮不可用，通知自动关闭；通知失败不影响业务操作。

## 部署

```sh
cp .env.example .env.local   # 填写 PUBLIC_URL、SESSION_SECRET、飞书凭证、POSTGRES_*、DATABASE_URL
docker compose -f deploy/docker-compose.yml up -d --build
```

## 让 Agent 使用

**MCP**：在 Claude Code、Cursor 等客户端添加远程 MCP 服务器 `<PUBLIC_URL>/mcp`，首次连接会跳到网页授权。

```sh
claude mcp add --transport http vspace https://vspace.example.com/mcp
```

**命令行**（`apps/cli`，无第三方依赖）：

```sh
npm i -g ./apps/cli          # 或 node apps/cli/bin/vspace.mjs
vspace login --server https://vspace.example.com
vspace mine
vspace idea add "每日挑战关卡"
vspace task add "补充埋点文档" --req <需求ID>
vspace status task <任务ID> done
vspace call search '{"query":"分享"}'
```

**Skill**：[packages/skill/SKILL.md](packages/skill/SKILL.md) 告诉 Agent 何时用哪个工具、要遵守哪些规则。

授权过的 MCP 客户端和命令行可以在网页「设置」里查看和撤销。

## 目录

```
apps/server     Hono 服务：REST、MCP、OAuth / 设备码授权、飞书登录与通知
apps/web        React 网页
apps/cli        命令行
packages/core   领域模型、Prisma、校验、事件描述
packages/skill  给 Agent 的使用说明
spec            需求、页面、设计决定记录
deploy          Docker 部署
```

需求和任务支持多个负责人或执行人、验收人和关联人，并可为每人填写职能角色。Agent 可用 `members` 整体设置或调用 `change_member` 增量调整；详情见 [Agent 接口](spec/04-agent-interface.md)。
