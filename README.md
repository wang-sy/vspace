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

从现有企业登录迁移时，可先将 `VSPACE_FEISHU_LOGIN_PILOT_APP_ID` 设为专属应用的 App ID，并保留原主登录。成员使用 VSpace 飞书登录一次即可关联已核实的历史身份，原有需求、任务、评论及个人设置仍归原账号。登录中的成员也可以从设置发起关联。首次加入需要确认时，服务端在五分钟内复用本次飞书授权。应用可用范围覆盖团队后，再将 `VSPACE_FEISHU_LOGIN` 设为 `true`。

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
npm install -g https://vspace.example.com/downloads/vspace/vspace-cli.tgz
vspace login --server https://vspace.example.com
vspace mine
vspace topic add "支付体验"
vspace req add "续费说明" --topic "支付体验" --priority P1
vspace reqs --topic "支付体验" --priority P1 --page-info
vspace show req <需求ID> --include-comments
vspace board --topic "支付体验"
vspace tools describe update_requirement
```

**团队工作流 Skill**

打开本站「设置」，复制适合自己客户端的安装命令。CLI 和 Skill 随站点版本发布。安装 Skill、连接 MCP 或登录 CLI 后，开一个新会话，请 Agent “用 VSpace 查我待验收的任务”来验证本人身份和读取能力。要更新 Skill，重新运行设置页的安装命令。支持其他 Skill 目录的客户端也可以将本站 `/downloads/vspace/SKILL.md` 保存为该目录下的 `vspace/SKILL.md`。

团队可以把下面这句写进采用 VSpace 的项目指引（例如 `AGENTS.md`），让“修一下”“继续做”“上线后盯一下”这些日常表达也能触发协作：

> 本项目用 VSpace 跟进团队工作。接手、推进、交接和验收共享事项时使用 vspace Skill，先找到现有事项，按实际证据同步状态。只读请求保持只读。

成员可以用“接着做登录失败的修复，交给测试时把复验入口留在原任务”发起工作。接手的人用“读原任务，告诉我该怎样复验”继续。完整的状态和写入规则见[团队工作流 Skill](packages/skill/SKILL.md)。

`vspace <命令> --help` 显示该命令接受的选项。`vspace tools describe <工具名>` 查看服务器声明的参数。复杂请求可以用 `vspace call <工具名> @请求.json` 或 `vspace call <工具名> -` 从文件或标准输入读取。脚本加 `--json`，通过退出码判断成功或失败。

首次授权由本人确认。已授权的 MCP 客户端和命令行可以在网页「设置」里查看和撤销。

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

侧栏的看板按状态展示需求卡片，卡片中可以展开子任务。网页和 `vspace board` 默认看需求，CLI 加 `--include-tasks` 同时统计任务。MCP 的 `board_summary` 默认合计两者，`byNodeType` 分开给出需求数和任务数。传 `includeTasks:false` 可取得需求看板的计数。

`vspace timeline --from 2026-12-01 --to 2026-12-07 --include-tasks` 按甘特窗口查看排期。MCP 的 `timeline` 可选 `dateMode:"gantt"` 查看计划和实际活动，或用缺省的 `lifecycle` 筛选存续区间。要回答“本周发生了什么”，使用 `get_activity`，传日期、`includeReplies:true` 和可选的 Topic，按 `nextOffset` 读取后续页。

团队概览和周报默认围绕 Topic、需求进展与风险，不排名或比较成员；`get_dashboard` 只有明确传 `groupBy: "member"` 才返回成员工作列表。动态以事项为主语，操作人作为次要信息。
