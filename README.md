# VSpace

> A self-hosted, agent-friendly workspace for team requirements: Topics → Requirements → Tasks, with everything else as comments.

团队自部署的需求协作服务。以 **Topic → 需求 → 任务** 为骨架，结构不卡死：需求可以暂不归属 Topic，先放在需求池里；零碎事可以直接建成任务挂在 Topic 下。每层都可以挂评论，文档、MR、进度、结论、决策都以评论形式沉淀，字段变化也自动记成系统评论。早期想法放在独立的想法池里，讨论出结论后再转成需求。标签全局共享、人人可维护，可以跨 Topic 筛选所有内容。系统自动记全创建、更新、状态流转、排期改期和决策的时间，作为以后做提醒和统计的基础数据。

每个人用团队 IM 账号登录（第一个实现是飞书），自己的 Agent 通过 MCP 或 CLI 以本人身份读写，能力与网页一致。IM 通知作为旁路，只订阅评论事件。

## 工作方式：Spec First

先把 spec 写清楚、讨论"什么是对的"，再实现。不为赶工期提前砍需求；第一版做多少，在 spec 定稿后单独决定。

## 目录

| 文件 | 内容 |
|---|---|
| [spec/01-overview.md](spec/01-overview.md) | 背景、目标、非目标、设计原则 |
| [spec/02-domain-model.md](spec/02-domain-model.md) | 数据模型：对象、字段、关系、状态 |
| [spec/03-pages.md](spec/03-pages.md) | 页面与功能 |
| [spec/04-agent-interface.md](spec/04-agent-interface.md) | 身份、MCP、CLI、Skill |
| [spec/05-notifications.md](spec/05-notifications.md) | 通知：基于评论事件的旁路系统 |
| [spec/06-scenarios.md](spec/06-scenarios.md) | 日常场景走查 |
| [spec/decisions.md](spec/decisions.md) | 已确定的决策及理由 |
| [spec/open-questions.md](spec/open-questions.md) | 待讨论问题 |

## License

[MIT](LICENSE)

## 开发状态

目前实现了部分领域规则、REST、鉴权、MCP、CLI 和 Agent Skill。网页、通知 worker、部署配置及完整领域验收尚未完成，尚不具备生产使用条件。

要求 Node.js 22 以上、pnpm 10。默认使用项目根目录下的 SQLite 数据库：

```sh
pnpm install
AUTH_DEV_LOGIN=true pnpm dev
pnpm test
pnpm typecheck
```

开发服务监听 8787，`GET /health` 为健康检查；`POST /auth/dev-login` 接收 `{"username":"示例"}`，以 httpOnly cookie 保存会话。生产模式禁止开发登录。

Prisma 模型的唯一源文件是 `packages/core/prisma/schema.template.prisma`，`packages/core/scripts/database.mjs` 根据 `DB_PROVIDER`（或兼容变量 `DB_DRIVER`）生成 SQLite 或 PostgreSQL schema。`pnpm db:migrate` 生成对应客户端并应用该数据库的版本化迁移。PostgreSQL 需要同时设置 `DB_PROVIDER=postgresql` 和 `DATABASE_URL`；切换数据库后需重新生成客户端。当前功能尚未完成，不应对生产数据库运行。

### 鉴权与 MCP

服务从项目根目录的 `.env.local` 读取本地配置。飞书登录需要 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`，回调默认为 `http://localhost:8787/auth/feishu/callback`；部署地址可通过 `PUBLIC_URL` 指定。`FEISHU_TENANT_KEY` 可指定团队企业；未指定时，首次成功登录的用户确定该部署的企业，初始化时应确保由团队成员首次登录。生产环境禁止 `AUTH_DEV_LOGIN=true`。

- 网页登录：`GET /auth/feishu`；开发登录：`POST /auth/dev-login`。
- 会话用户可在 `/api/tokens` 创建、列出或吊销个人 token（`POST`、`GET`、`DELETE /api/tokens/:id`）；创建时仅返回一次明文。
- 设备登录：`POST /auth/device/code`，访问返回的验证地址并确认，再向 `POST /auth/device/token` 轮询。
- MCP 地址为 `/mcp`，支持 OAuth 2.1 动态注册与 PKCE，也接受个人 bearer token。授权服务器和资源元数据位于 `/.well-known/oauth-authorization-server` 与 `/.well-known/oauth-protected-resource/mcp`。

### CLI 与 Skill

先运行 `pnpm --filter @vspace/cli build`，可使用 `node apps/cli/dist/index.js --help`，或执行 `npm install -g ./apps/cli` 安装 `vspace`。运行 `vspace --server https://你的服务地址 login`，按提示打开浏览器并确认设备码；`vspace whoami` 查看身份，`vspace logout` 吊销当前 token。服务地址保存在 `~/.config/vspace/config.json`，token 保存在权限为 600 的 `~/.config/vspace/.env.local`。可通过 `--server` 或 `VSPACE_SERVER` 指定地址，切换服务须重新登录。

例如 `vspace reqs list --filter topicId=无 --json`、`vspace tasks update <id> --data '{"status":"进行中"}'`；各子命令通过 `--help` 查看。Agent 指南可从 `/skill/SKILL.md` 下载，也可查看 [SKILL.md](packages/skill/SKILL.md)。
