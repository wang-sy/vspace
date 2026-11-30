# 04 身份与 Agent 接口

## 身份

- 唯一身份是团队 IM 的用户。身份提供方通过适配层接入，第一个实现是飞书（以 open_id 标识）。
- 网页登录：IM 的 OAuth。
- MCP：采用 HTTP 传输，用 OAuth 授权，授权页走 IM 登录。
- CLI：设备码登录，在浏览器里用 IM 账号确认。
- 只有部署方团队的成员可以登录；团队外的人不能登录，也看不到任何内容。
- 每次写操作都记录操作人；通过 Agent 写入的，还要记录客户端名称。

## 能力清单（MCP 工具）

MCP、CLI 和网页共用同一套后端 API；网页上的每个操作都有对应的 MCP 工具。

| 能力 | MCP 工具 |
|---|---|
| 列出 / 查看 Topic | `list_topics` / `get_topic` |
| 列出需求（可按 Topic、状态、类型、人、优先级、标签、是否阻塞、预计上线、创建时间筛选；Topic 可传"无"查未归类需求） | `list_requirements` |
| 查看需求的完整上下文（字段 + 任务 + 评论流） | `get_requirement` |
| 新建 / 更新需求（Topic 可不填；归入或更换 Topic、打标签、排期、改计划时间并附原因，都走更新） | `create_requirement` / `update_requirement` |
| 列出任务（可按需求、Topic、执行人、验收人、状态、类型、标签、是否阻塞筛选；需求或 Topic 可传"无"） | `list_tasks` |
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
| 搜索 | `search` |

## Skill

团队统一安装一份 Skill，告诉 Agent：

- 怎么连接和登录。
- 什么时候应该主动写入：开工、阶段进展、提交 MR、完成、发现 Bug、冒出新想法时。
- **写入粒度**：只写对别人有用的节点，不要把每次提交、每轮对话都写进来。一个阶段的进展合成一条评论；状态变化用更新接口，不要再重复写一条"我改了状态"的评论。
- 写入规范：进度写成评论；链接直接贴进评论；状态变化调用更新接口。
- 动手前先调用 `get_requirement` 拿上下文。
- 不确定需求归哪个 Topic 时，可以先不填，留在「未归类」；不要为了归类而猜。
- 打标签前先调 `list_tags`，优先复用已有标签；确实没有合适的再新建。
- 对话里拍板了某件事时，把结论和理由写成一条评论（`add_comment`）。
- 排期时填写预计上线时间；改期时写原因。
- **状态要跟着实际进展及时更新**，并且用准确的状态，不要用笼统的"做完了"：
  - 任务：提测或交付了是"待验收"，验收通过是"已完成"。
  - 需求：任务都完成后进入"验收中"（系统会自动推进），整体验收通过是"待上线"，发了灰度是"灰度中"，全量是"已完成"。
- 零碎事直接建任务，挂在合适的 Topic 下；不要为了一件小事建需求。拿不准放哪就先不挂。
- 想法、需求、任务怎么选：还没确定要不要做是想法；确定要做、需要拆分或走上线的是需求；能直接动手的是任务。
- 上线后发现问题：不要重新打开已完成的需求；新建 Bug 类型的任务或需求，并用 `link` 关联到原来的需求或任务。
- 发现重复：取消其中一个，原因写"重复"，并关联到保留的那个。
- 卡住时标记阻塞并写明原因，解除后取消标记。
- 新建需求时按实际情况给出优先级；拿不准就用默认的 P2。

## 待定

- 技术方案见 07-architecture。

创建及更新需求、任务可传 `members: [{user, duty, role}]` 整体替换；user 为用户 ID 或唯一名称，duty 为 owner（负责人/执行人）、reviewer（仅任务的验收人）或 member（关联人），role 为可选的自由文本。旧单人字段仍可作为兼容输入。`change_member` 以 action add/remove/update 增量调整成员，update 可传 newDuty 和 role。列表支持 memberId 与 role 筛选。CLI 可重复传 `--member 用户:职责:角色`，或使用 `member add/remove/update`。

### 聚合与时间线工具

`board_summary` 返回 `byStatus`、按 Topic 名称计数的 `byTopic`，以及未结束的 `overdue` 和 `blocked` 事项；传 `includePersonSummary: true` 时附带按用户 ID 计数的 `byPerson`。`timeline` 返回 `requirements` 和 `tasks`，默认仅返回需求；`includeTasks: true` 包含任务。`from` 和 `to` 为 `YYYY-MM-DD`，按事项时间区间交集筛选。两工具均接受 `topicIds`、`memberId`、`role`、`status`、`priority`、`type`、`mine`、`overdue`、`blocked`、`unfinished`、`query`。网页使用 `GET /api/aggregate`，数组以逗号分隔；工具可通过 MCP、CLI 的 `vspace call` 或 `POST /api/tools/:name` 调用。

`get_dashboard` 默认返回事项及 Topic 进展，不返回成员工作列表；仅明确传 `groupBy: "member"` 才附带成员列表。动态和周报以 Topic 和事项为主语，不排名、不比较成员；操作人只作次要背景。完成度排除已取消需求，近 7 天以实际开始和完成时间计算，未来 14 天上线按预计日期计算。
