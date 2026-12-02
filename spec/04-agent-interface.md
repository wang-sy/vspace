# 04 身份与 Agent 接口

## 身份

- 唯一身份是团队 IM 的用户。身份提供方通过适配层接入，第一个实现是飞书（以 open_id 标识）。
- 网页登录：IM 的 OAuth。
- CLI：设备码登录，在浏览器里用 IM 账号确认。
- 只有部署方团队的成员可以登录；团队外的人不能登录，也看不到任何内容。
- 每次写操作都记录操作人；通过 Agent 写入的，还要记录客户端名称。

## CLI 操作目录

常用操作有独立的 CLI 命令，全量操作都可通过 `vspace call <操作名>` 访问。网页复用领域逻辑，并提供首次授权、飞书身份关联和访问令牌管理。实际可用参数以当前服务器的工具目录为准。

| 能力 | CLI 操作名 |
|---|---|
| 本人身份、时区和通知 | `get_me` / `update_my_settings` |
| 查成员与实际使用的职能 | `list_users` / `list_member_roles` |
| 创建、查看、修改和归档 Topic | `create_topic` / `list_topics` / `get_topic` / `update_topic` |
| 预览来源 Topic 的迁移数量、合并 | `preview_topic_merge` / `merge_topics` |
| 建群、绑群、同步成员 | `manage_node_chat` |
| 列出需求（可按 Topic、状态、类型、人、优先级、标签、是否阻塞、预计上线、创建时间筛选；Topic 可传 `none`查未归类需求） | `list_requirements` |
| 查看需求、子任务和讨论 | `get_requirement`，要读评论及链接传 `includeComments:true` |
| 收尾候选、确认仍在进行、批量完成 | `list_cleanup_candidates` / `confirm_requirement_active` / `finish_requirements` |
| 新建 / 更新需求（Topic 可不填；归入或更换 Topic、打标签、排期、改计划时间并附原因，都走更新） | `create_requirement` / `update_requirement` |
| 列出任务（可按需求、Topic、执行人、验收人、状态、类型、标签、是否阻塞筛选；需求或 Topic 可传 `none`） | `list_tasks` |
| 新建 / 更新任务（需求、Topic 都可不填；挂到需求或 Topic 下、改执行人、改状态都走更新） | `create_task` / `update_task` |
| 添加 / 解除关联（想法、需求、任务之间） | `link` / `unlink` |
| 列出 / 查看想法（可按状态、标签、提出人筛选） | `list_ideas` / `get_idea` |
| 新建 / 更新想法（含结论、标签） | `create_idea` / `update_idea` |
| 列出标签（含使用次数，打标签前用来复用已有标签） | `list_tags` |
| 新建 / 改名 / 改说明 / 归档标签 | `create_tag` / `update_tag` |
| 合并标签 | `merge_tags` |
| 按标签查所有内容（想法、需求、任务） | `list_by_tags` |
| 想法转需求（Topic 可选） | `convert_idea` |
| 发评论（可附链接；传父评论 ID 即为回复） | `add_comment` |
| 编辑 / 撤回自己的评论 | `edit_comment` / `retract_comment` |
| 查某个节点的变更记录（状态流转、排期变更等，可按字段过滤） | `get_history` |
| 查看某条评论的讨论串 | `get_comment_thread` |
| 把讨论串标记为已解决 | `resolve_comment` |
| 我的待办（等我验收、我在做的、我被卡住的、和我有关的新评论） | `list_my_items` |
| 团队概览（与「和我相关 · 团队」一致） | `get_dashboard` |
| 最近动态、周报取材 | `get_activity`，`includeReplies:true` 包含在旧讨论下新发的回复 |
| 搜索 | `search`，`includeComments:true` 同时查询可见的评论正文 |
| 查标签操作历史、评论旧版本 | `get_tag_history` / `list_comment_versions` |
| 读讨论流 | `list_comments`，仅显式 `markRead:true` 更新查看时间 |

## Skill

站点「设置」提供同一版本的 [Skill](../packages/skill/SKILL.md)、CLI 安装包和设备码登录指引。固定下载路径是 `/downloads/vspace/SKILL.md` 和 `/downloads/vspace/vspace-cli.tgz`。

团队可在项目指引中约定自动同步。Agent 先读取原事项和验收条件，在实际开工、交付、受阻、交接或验收变化时更新同一个事项。评论保存产物入口、已核实结果及下一步，状态变动由系统留痕。只读查询按用户指定的窗口和范围取证。具体的状态、通知、重试和收尾规则见 Skill。

## 参数与返回值

`vspace tools describe <操作名>` 提供输入结构、调用示例和成功响应的 JSON Schema。失败时 CLI 返回非零退出码，`--json` 模式将结构化错误写入标准错误。返回对象未标注的字段不应作为下一次调用的参数。未知字段会触发错误。

`list_requirements`、`list_tasks` 和 `list_ideas` 默认返回当前页数组。传 `withPageInfo:true` 会得到 `items`、`offset`、`limit`、`hasMore`、`nextOffset`。每页最多 200 条。CLI 的 `--all` 表示包含已结束事项，完整遍历用 `--page-info` 和 `--offset`。

`get_activity` 默认每页 50 条，返回上述分页对象。日期首尾均包含，以本人时区计算。默认查询顶层记录，写周报时传 `includeReplies:true`。讨论搜索会跳过已撤回或来源受限的正文。

创建 Topic、想法、需求、任务、标签，以及 `convert_idea` 和 `add_comment` 支持可选的 `idempotencyKey`。相同用户重试同一次操作时复用键和业务参数，服务返回已产生的资源；同一操作用同一键提交不同参数会报告冲突。

创建及更新需求、任务可传 `members: [{user, duty, role}]` 整体替换；user 为用户 ID 或唯一名称，duty 为 owner（负责人/执行人）、reviewer（仅任务的验收人）或 member（关联人），role 为可选的自由文本。旧单人字段仍可作为兼容输入。`change_member` 以 action add/remove/update 增量调整成员，update 可传 newDuty 和 role。列表支持 memberId 与 role 筛选。CLI 可重复传 `--member 用户:职责:角色`，或使用 `member add/remove/update`。

### 聚合与时间线工具

`board_summary` 默认汇总需求和任务，`byNodeType.requirement`、`byNodeType.task` 提供各自的数量、状态和 Topic 分布。传 `includeTasks:false` 只看需求。返回值中 `overdue`、`blocked` 是未结束事项，`byPerson` 仅在传 `includePersonSummary:true` 时出现。

`timeline` 默认返回需求，传 `includeTasks:true` 同时返回任务。日期采用 `YYYY-MM-DD`。`dateMode:"lifecycle"`（默认）查询事项存续区间；`dateMode:"gantt"` 按网页甘特窗口的计划和活动规则筛选，子任务命中时可从 `parentRequirements` 读到额外父需求。CLI 的 `timeline` 默认使用甘特口径。

`get_dashboard` 默认返回事项及 Topic 进展，不返回成员工作列表；仅明确传 `groupBy: "member"` 才附带成员列表。动态和周报以 Topic 和事项为主语，不排名、不比较成员；操作人只作次要背景。近 7 天以实际开始和完成时间计算，未来 14 天上线按预计日期计算。
