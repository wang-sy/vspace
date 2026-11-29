---
name: vspace
description: 使用 VSpace 读取团队工作上下文并在工作的重要节点记录进展、状态和决策。
---

# VSpace 团队协作

## 连接和身份

向部署方获取服务地址。优先在支持 OAuth 的 MCP 客户端中添加 Streamable HTTP 地址 `https://<服务地址>/mcp`，按照客户端提示通过团队飞书账号登录并授权；客户端会发现授权服务器。每个 Agent 使用自己的团队成员身份，写入会记录操作者和客户端名称。不要把 token、设备码或其他凭证写进评论、仓库、命令历史或日志。

CLI 是备选入口。在项目中运行 `pnpm --filter @vspace/cli build`，再安装或链接该包以使用 `vspace`；运行 `vspace --server https://<服务地址> login`，打开终端提示的验证地址，在浏览器登录并确认。之后服务地址保存在 `~/.config/vspace/config.json`，个人 token 仅保存在 `~/.config/vspace/.env.local`。`vspace whoami` 查看身份，`vspace logout` 吊销当前 token 并清除本地凭证。可用 `--server` 或 `VSPACE_SERVER` 指定服务地址；`--json` 输出机器可读 JSON。切换服务请重新登录。

CLI 通过 JSON 对象传递写入字段，例子：

```sh
vspace reqs list --filter topicId=无 --json
vspace reqs get <需求ID> --json
vspace tasks create --data '{"title":"续费设置页","requirementId":"<需求ID>"}'
vspace tasks update <任务ID> --data '{"status":"进行中"}'
vspace comment add --data '{"node":{"kind":"task","id":"<任务ID>"},"content":"已提交 MR：https://example.com/mr/1"}'
vspace tags list --json
vspace decisions --filter topicId=<TopicID> --json
vspace history <节点ID> --field status --json
vspace my --json
vspace dashboard --json
vspace search 续费 --json
```

`vspace --help` 和 `vspace <命令> --help` 展示其余命令：`topics`、`reqs`、`tasks`、`ideas`、`tags`、`comment` 的增查改，以及想法转换、标签合并、关联、决策和讨论串操作。`--filter 字段=值` 可重复；完整字段以服务端接口和 MCP 工具 schema 为准。

## 日常工作

1. 动手前先调用 `get_requirement`，阅读需求、任务和评论上下文；涉及其他节点也先查询，避免重复创建。
2. 还没决定是否做的是想法；确定要做且需拆分或上线的是需求；可直接动手的是任务。零碎事直接建任务，可挂 Topic，也可暂不归属。需求归属不确定时先放需求池，不要猜 Topic。
3. 开工、阶段性进展、提交 MR、完成、发现 Bug 或新想法时主动记录。只写对别人有用的节点，将一个阶段的进展合成一条评论；不要逐次记录提交或对话。进度、PRD、设计稿、MR 和验收证据写评论并直接附链接；状态变化调用更新接口，无需再发重复的状态评论。
4. 状态必须反映真实进展：任务提测或交付为「待验收」，验收通过才是「已完成」；需求的任务全部完成后系统自动推进至「验收中」，整体验收通过为「待上线」，发布灰度为「灰度中」，全量上线才为「已完成」。无需上线的需求在验收通过后可完成。不要把代码合入、部署、灰度或未验证等同于全量完成。
5. 卡住时标记阻塞并写原因，解除后取消标记；阻塞独立于状态。新建需求根据事实选择 P0–P3，拿不准用 P2。排期时填写预计上线日期，改期时记录原因。
6. 打标签前先调用 `list_tags`，优先复用现有标签，确无合适标签再创建。
7. 对话或会议拍板时用 `add_comment` 标记决策，并填写实际决策时间和决策人。决定变更时新增决策，再用 `mark_decision` 将旧决策标为被取代，保留历史。
8. 验收中发现问题在原需求下处理；上线后发现问题时保持原需求完成状态，根据规模新建 Bug 任务或需求，并用 `link` 关联原需求或任务。
9. 发现重复时取消其中一个，原因写「重复」，用 `link` 关联保留的对象；不要物理删除历史。
