---
name: vspace
description: 在团队的 VSpace 里查看和更新想法、需求、任务和评论。用户提到需求进度、我的待办、提想法、拆任务、写评论、标记阻塞、团队在做什么时使用。
---

# VSpace

VSpace 是团队的需求协作空间：**Topic（长期方向）→ 需求 → 任务**，加上想法池、标签和评论。所有变化都会自动写成系统评论，团队能看到是谁、通过 Agent 做的。

## 接入

优先用 MCP：服务器地址 `<站点>/mcp`，首次连接会在浏览器里请用户授权。

没有 MCP 时用命令行：

```sh
vspace login --server <站点>     # 浏览器确认验证码
vspace call <工具名> '<JSON>'     # 调用任意工具，和 MCP 工具同名同参数
vspace tools                     # 列出全部工具
```

## 常用工具

| 场景 | 工具 |
|---|---|
| 我该处理什么 | `list_my_items` |
| 团队 / 某个 Topic 在做什么 | `get_dashboard`（可传 `topicId`） |
| 找东西 | `search`、`list_requirements`、`list_tasks`、`list_ideas`、`list_topics` |
| 记一个想法 | `create_idea` |
| 想法有结论、转成需求 | `update_idea`（写 `conclusion`）、`convert_idea` |
| 建需求 / 任务 | `create_requirement`、`create_task` |
| 改状态、负责人、排期、阻塞 | `update_requirement`、`update_task` |
| 讨论 | `add_comment`、`list_comments`、`resolve_comment` |
| 查成员 ID | `list_users` |
| 为 Topic、需求或任务建群、绑定现有群、同步成员 | `manage_node_chat` |

## 规则

1. **先查再写**：创建前用 `search` 确认没有重复；人名先用 `list_users` 换成 ID。
2. **不确定就不填**：不知道归哪个 Topic 时不传 `topicId`，内容会进入「未归类」，不要猜。
3. **状态按实际进展改**。需求：待排期 → 待开始 → 进行中 → 验收中 → 待上线 → 灰度中 → 已完成；任务：待开始 → 进行中 → 待验收 → 验收中 → 已完成。暂停、取消需求必须写 `reason`。
4. **阻塞要写原因**：`blocked: true` 时必须带 `blockedReason`，写清卡在哪里、需要谁。
5. **推迟排期写原因**：修改预计上线日期时填 `reason`，系统会记录推迟次数。
6. **评论里贴链接**：文档、设计稿、MR 链接直接写进评论正文，系统会识别成卡片。
7. 不能删除任何内容；用取消、关闭、归档代替。
8. 回复用户时用标题和人名，不要只给 ID。

需求和任务可用 members 设置多人：user 为用户 ID 或唯一名称，duty 为 owner（负责人/执行人）、reviewer（任务验收人）或 member（关联人），role 为可选自由职能。更新 members 会整体替换；只调整一人时使用 change_member 的 add、remove 或 update，避免覆盖其他成员。

建群传 `nodeType`、`id` 和 `action: "create"`。节点已有群时会复用并邀请缺少的相关成员。绑定现有企业私有群传 `action: "bind"` 及 `chatId`，解除时传 `chatId: null`。向用户说明未邀请人数 `uninvitedCount` 和待审批人数 `pendingCount`。

### 跨团队汇总与排期

写周报或检查整体进度时，可先调用 `board_summary` 获取按状态、Topic 的数量（传 `includePersonSummary: true` 可附带成员计数）及逾期、阻塞列表；调用 `timeline` 并传 `from`、`to`（YYYY-MM-DD）获取与时间范围相交的需求，传 `includeTasks: true` 同时返回任务。支持按 `topicIds`、`memberId`、`role`、`status`、`priority`、`type`、`mine`、`overdue`、`blocked`、`unfinished`、`query` 筛选。计数反映当前记录，不能代替验收结论。

团队概览和周报默认围绕 Topic、需求进展与风险，不排名或比较成员；`get_dashboard` 只有明确传 `groupBy: "member"` 才返回成员工作列表。动态以事项为主语，操作人作为次要信息。
