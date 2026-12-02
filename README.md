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
- `HOST`：监听地址，默认 `127.0.0.1`；需要对外监听时显式设置为 `0.0.0.0`。
- `SESSION_SECRET`：生产环境必填。
- `NOTIFICATIONS_ENABLED=false`：停止通知轮询，保留 Outbox 中待处理记录。
- 数据库：默认 SQLite；切换 PostgreSQL 设置 `DB_PROVIDER=postgresql` 和 `DATABASE_URL`，再执行 `pnpm db:migrate`。

### 飞书

在飞书开放平台创建自建应用，填写 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`，并在「安全设置 → 重定向 URL」添加：

```
<PUBLIC_URL>/auth/feishu/callback
```

在企业部署中，设置 `FEISHU_TENANT_KEY` 和 `VSPACE_FEISHU_LOGIN=true`，以 VSpace 自建应用登录并校验企业身份。首次登录会尝试关联原有账号，以保留事项归属。应用需要开通机器人、以应用身份发消息、建群、查看群信息、查看和添加群成员，以及登录所用的用户邮箱和邮箱查人权限。应用的可用范围应覆盖要登录和接收通知的成员。

Topic、需求和任务的详情页都可以创建协作群或绑定已有的企业内部私有群。创建后可以同步新增成员。创建、完成、取消和归档会通知本层和直属上层的相关人及已绑定群。普通状态变化只发到当前群，验收、指派和阻塞按职责提醒。完整规则和重试行为见[分层通知](spec/05-notifications.md)。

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

## 看板和甘特图

侧栏的「看板」跨 Topic 展示需求或任务；可按 Topic、成员、角色、优先级、类型和关键词筛选，并可按 Topic、负责人或角色分泳道。拖动卡片更新状态，失败时显示服务端原因。Topic 页面也提供对应页签。甘特图按 Topic 或负责人展示需求及展开的任务；需求两端可调整计划开始和截止日期，任务可调整截止日期。筛选保存在链接中，可分享给其他团队成员。

Agent 可调用 `board_summary` 获取状态、Topic 计数（传 `includePersonSummary: true` 可附带成员计数）和逾期、阻塞事项；`timeline` 获取需求和日期，传 `includeTasks: true` 包含任务，`from`、`to` 接受 `YYYY-MM-DD`。二者支持 `topicIds`、`memberId`、`role`、`status`、`priority`、`type`、`mine`、`overdue`、`blocked`、`unfinished`、`query` 筛选；同样可通过 `vspace call`、MCP 或 `/api/tools/:name` 调用。

团队概览和周报默认围绕 Topic、需求进展与风险，不排名或比较成员；`get_dashboard` 只有明确传 `groupBy: "member"` 才返回成员工作列表。动态以事项为主语，操作人作为次要信息。
