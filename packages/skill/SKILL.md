---
name: vspace
description: 用 vspace CLI 跟进团队共享工作。用户在已接入 VSpace 的项目说“修一下”“接着做”“提 MR”“上线后盯一下”“交给测试”时，找到原事项，在开工、里程碑、阻塞、交接和验收时同步进展。也用于查待办、看板、周报、提想法、建需求和拆任务。收到单个带 ?handoff=agent 的 VSpace 链接时，读取事项与讨论并汇总进展和待办。只读请求保持只读。
---

# 用 VSpace CLI 跟进团队工作

始终在同一个事项继续，给下一位接手的人留下交付物、验证办法和还差什么。以下命令由 Agent 在终端执行，用户可以直接用日常语言交代工作。

## 第一次接入

从团队站点的「设置」安装 CLI 和本 Skill，用 `vspace login --server <站点>` 开始设备码授权，由本人在浏览器确认。首次使用或切换站点后，运行 `vspace whoami` 核对账号和站点。CLI 缺失或授权失败时，说明待同步的事项及错误，独立工作照常继续。

常用入口见 `vspace --help`，单个命令的参数见 `vspace <命令> --help`。脚本和 Agent 用 `--json` 读取结构化结果，通过退出码区分成功和失败。完整命令目录见 `vspace help all`。

## 收到一条交接链接

用户只发来带 `?handoff=agent` 的 VSpace 事项链接时，直接用本人已登录的 CLI 回答“现在到哪了、下一步是什么”。执行 `vspace show '<完整链接>' --include-comments --json`，从结果核对事项 ID、状态、负责人、讨论和回复。CLI 会核对链接和登录站点。若未获授权或查不到事项，说明失败在哪一步。

CLI 0.3.0 起支持直接传链接，可用 `vspace --version` 查看版本。旧版若提示 `show` 缺少参数，先用 `vspace whoami` 核对链接所属站点，再从路径取类型和 ID。需求用 `vspace show req <ID> --include-comments --json`，任务用 `vspace show task <ID> --include-comments --json`，Topic 用 `vspace show topic <ID> --json`，并用 `vspace call list_comments '{"node":{"type":"topic","id":"ID"},"markRead":false}' --json` 读讨论。用实际 ID 替换示例值，沿用相同的只读范围。

- **Topic**：按返回的 ID 运行 `vspace reqs --topic <ID> --page-info --json` 和 `vspace tasks --topic <ID> --page-info --json`，按 `nextOffset` 继续翻页。要纳入已结束事项时加 `--all`。读与当前进展相关的需求或任务讨论。
- **需求**：结果已含子任务、需求和子任务的讨论。根据需要用 `vspace show topic <topic.id> --json` 核对所属方向。
- **任务**：核对执行人、验收人和阻塞原因。结果有 `requirement.id` 时用 `vspace show req <ID> --include-comments --json` 回读父需求；有 `topic.id` 时可回读所属 Topic。

答复应列出已核实的进展、影响交付的阻塞、下一步和已有负责人。用记录日期或事项链接指明依据；尚无负责人或验收结论时标为待确认。单独的链接仅授权读取，保留未读提示及现有记录。

## 开工前认准事项

1. 有链接或 ID 就直接查看。`vspace show task <ID> --include-comments` 读取任务和讨论；`vspace show req <ID> --include-comments` 同时读取需求、子任务和讨论。读取保留本人的未读提示。续办时先看上一次的交接和用户最新的范围。
2. “我先做什么”用 `vspace mine`。“接着修登录失败”用 `vspace search '登录失败' --include-comments`。个人待办只含与本人相关的事项，全团队查重使用搜索。有同名事项就对照归属、负责人和产物；需要写入且仍无法定位时再请用户确认。只读比较可直接并列回答。
3. 先确认这次要交付什么、涉及哪个端或环境、何时算完成。以用户最新指令和指定的原始材料为准。项目已约定同步或用户要求跟进该事项时，直接更新。只读排查、日报和个人草稿按用户指定的范围处理。
4. 查重后再创建。待讨论的建议用 `vspace idea add`，跨人交付、整体需验收的结果用 `vspace req add`，独立执行的工作用 `vspace task add`，挂到现有需求加 `--req <ID>`。只有分工或验收条件需要独立跟进时才拆分。Topic 拿不准可留空。

## 执行、交接和验收

| 事实发生变化 | Agent 执行的命令和留下的记录 |
|---|---|
| 已经开工 | `vspace status task <ID> in_progress`。直接执行需求时将 `task` 换为 `req`。任务可能自动推进父需求，先回读再决定是否更新父项。 |
| 有可复查的阶段结果 | `vspace comment task <ID> '结果、证据链接和下一步' --idempotency-key <本次唯一键>`。设计稿、MR、目标环境版本、验收结论均可作证据。相同结果的轮询无需再写。 |
| 遇到实际阻塞 | `vspace block task <ID> --reason '缺什么，依赖谁或哪个事件，如何复验'`。解除时用 `vspace unblock task <ID>`。只标受影响的事项。 |
| 可以交给测试 | 在原任务用 `vspace comment` 留下复验入口、预期和待验部分；已明确验收人且需要调整时用 `vspace member add task <ID> <用户> --duty reviewer`。最后用 `vspace status task <ID> to_review`。实际开始验收用 `reviewing`，退回写复现差异再改回 `in_progress`。 |
| 达到约定的完成条件 | `vspace status task <ID> done`。需求验收中为 `reviewing`，验收通过待发布为 `ready`，实际灰度为 `rolling_out`。达到需求自己的验收条件再完成，核对尚未结束的子任务。 |
| 范围改变或暂停 | 分端记录最新决定。推迟排期、暂停或取消需求写明原因。取消整个需求默认会连带取消未完成子任务，仅收窄一个端时在原事项更新约定。 |

评论、指派、状态变化都可能按站点配置触发飞书通知。用户要求完全静默时，在当前对话交接，暂缓会发通知的写入。调整一个成员用 `vspace member`；长尾接口中的 `members` 会整体替换。部署、外部系统写入和建群依照实际授权。团队记录只写可共享的摘要和链接，去掉凭证、私人聊天及无关个人信息。

例如用户说“网页上线，移动端只提 MR”。分别记录网页生产版本、原入口回读情况，以及移动端 MR 和待评审项。交接时写明谁在什么条件下继续；“已通知”和“已接手”各自需要证据。多位 Agent 共同推进时，由一位汇总原事项，其他参与者将结果留在对应子任务。

用户说“盯到恢复”，就从原业务入口、指标或自然流量验证。保留观测窗口、样本和剩余验收条件，例如“下一笔自然事件到达后核对到账”。收到停止指令时留下最后观察点。对性能比较保持同一入口、基线和起止事件。只回收本次测试产生的临时资源。

## 查询与可靠写入

- 看当前积压用 `vspace board`，默认看需求，加 `--include-tasks` 同时统计任务。看排期用 `vspace timeline --from YYYY-MM-DD --to YYYY-MM-DD --include-tasks`。
- 查这周实际发生的事用 `vspace activity --from YYYY-MM-DD --to YYYY-MM-DD --include-replies --json`。日期按账号时区计算，需要时加 `--topic <ID>`；按 `nextOffset` 用 `--offset` 翻到 `hasMore:false`。用 `vspace reqs` 或 `vspace tasks` 枚举事项时加 `--page-info`，范围含已结束事项再加 `--all`。
- 创建或发表评论时为本次操作生成唯一 `--idempotency-key`。响应丢失后使用原键及原参数重试。普通更新超时先回读详情，再补缺失的步骤。保留他人已经更新的字段。
- 碰到合并标签、转换想法、查状态历史等低频操作，用 `vspace tools` 查操作名，`vspace tools describe <操作名>` 查参数和示例，再用 `vspace call <操作名> @请求.json --json` 执行。支持幂等的操作在 JSON 中传 `idempotencyKey`。只有用户明确要求按人汇总时才选择成员分组。
