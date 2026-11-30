# 07 技术方案

2026-11-29 确定：TypeScript 全栈；通过 ORM 访问数据库，生产用 PostgreSQL，本地开发和测试用 SQLite；团队成员 = 同一个飞书企业的用户（不设白名单），网页、API、MCP、CLI 全部实现。

## 总体结构

```mermaid
flowchart LR
    Web[网页 SPA] --> API
    MCP[MCP 服务<br/>Streamable HTTP + OAuth 2.1] --> Core
    CLI[CLI<br/>设备码登录] --> API
    API[REST API] --> Core[领域层<br/>状态规则 / 自动推进 / 系统评论]
    Core --> ORM[ORM] --> DB[(数据库<br/>生产 PostgreSQL / 本地 SQLite)]
    DB -. outbox 表，与写入同一事务 .-> Worker[通知 worker]
    Worker --> IM[IM 适配层<br/>飞书：登录 / 机器人消息]
```

- **单体应用**：一个 Node 进程同时提供 REST API、MCP、网页静态资源和通知 worker。自部署只需要"应用 + 数据库"。
- **数据库无关**：只使用 ORM 的通用能力，不用任何数据库特有功能（扩展、特有类型、原生 SQL）。必须支持 PostgreSQL；本地先用 SQLite 跑通。
- **领域层是唯一的写入口**：REST 和 MCP 都调用同一组领域命令。每个命令在一个事务里完成：修改对象、写系统评论（带结构化变更数据）、写 outbox 事件。
- **一份 schema 多处复用**：每个能力用 zod 定义一次输入输出，REST 校验、MCP 工具描述、CLI 参数、前端类型都从它派生。
- **通知是旁路**：worker 轮询 outbox 中的评论事件，按 05 的规则计算接收人，通过 IM 适配层发送；失败重试，不影响主线。

## 技术选型

| 部分 | 选型 |
|---|---|
| 语言 / 运行时 | TypeScript，Node.js ≥ 22，pnpm workspace |
| HTTP 框架 | Hono（@hono/node-server） |
| ORM | Prisma：一份 schema，只用通用字段类型，不用数据库特有功能；生产切换为 PostgreSQL provider，迁移由 Prisma 生成 |
| 数据库 | 生产 PostgreSQL；本地开发与测试 SQLite |
| 搜索 | 第一版用 ORM 的通用模糊匹配（LIKE），不依赖数据库扩展 |
| 校验 | zod |
| MCP | @modelcontextprotocol/sdk，Streamable HTTP 传输 |
| 前端 | React + Vite + React Router + TanStack Query + Tailwind CSS |
| CLI | Node 可执行包（commander） |
| 测试 | Vitest，用 SQLite（文件或内存库）跑全部测试；CI 可以额外用 Postgres 跑一遍 |
| 部署 | Docker 镜像 + docker-compose；配置全部走环境变量 |

## 仓库结构

```
apps/server     REST API、MCP、OAuth、通知 worker、托管网页静态资源
apps/web        网页
apps/cli        CLI
packages/core   领域模型、zod schema、领域命令、状态规则、DB schema 与迁移
packages/skill  给 Agent 用的 Skill
deploy/         Dockerfile、docker-compose.yml、.env.example
```

## 鉴权

- **网页**：飞书 OAuth 登录，服务端 session（httpOnly cookie）。
- **团队成员判定**：登录用户的飞书 `tenant_key` 等于配置的 `FEISHU_TENANT_KEY`（未配置时取应用所在企业）。同企业的人谁都能进，不设白名单。
- **MCP**：应用内置 OAuth 2.1 授权服务（授权服务器元数据、动态客户端注册、PKCE），授权页复用网页登录。
- **CLI**：设备码流程，浏览器确认后换取个人 token；网页"我的"里可以查看和吊销 token。
- **开发模式**：`AUTH_DEV_LOGIN=true` 时提供免飞书的开发登录，生产环境禁止开启。

## IM 适配层

```ts
interface IMAdapter {
  authorizeUrl(state: string, redirectUri: string): string
  exchangeCode(code: string, redirectUri: string): Promise<IMUser>   // 含 tenantKey
  isTeamMember(user: IMUser): boolean
  sendDirect(userId: string, message: IMMessage): Promise<void>
  sendToChat(chatId: string, message: IMMessage): Promise<void>
}
```

第一个实现是飞书；未配置飞书凭证时使用空实现（不发通知）。

## 配置（环境变量）

| 变量 | 说明 |
|---|---|
| `DB_DRIVER` | `postgresql` / `sqlite`（默认 sqlite） |
| `DATABASE_URL` | 连接串；SQLite 时为文件路径 |
| `HOST` | 监听地址，默认 `127.0.0.1`；显式设置 `0.0.0.0` 可监听所有网卡 |
| `PUBLIC_URL` | 服务对外地址，用于 OAuth 回调和消息里的链接 |
| `SESSION_SECRET` | session 签名密钥 |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | 飞书自建应用凭证 |
| `FEISHU_TENANT_KEY` | 可选，团队所在企业 |
| `AUTH_DEV_LOGIN` | 仅开发环境 |
