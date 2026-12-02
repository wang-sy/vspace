import { NODE_TYPE_LABELS, type NodeType } from './enums.ts';

/** 消息卡片和节点详情使用同一段可直接交给 Agent 的只读请求。 */
export function buildAgentHandoffPrompt(type: NodeType, id: string, title: string, url: string): string {
  // 普通节点 ID 可直接复制，含特殊字符的 ID 按单个 shell 参数引用。
  const arg = /^[a-zA-Z0-9_-]+$/.test(id) ? id : "'" + id.replaceAll("'", "'\\''") + "'";
  const node = `VSpace ${NODE_TYPE_LABELS[type]}「${title}」（${url}）`;
  if (type === 'requirement') {
    return `请梳理 ${node}，用 MCP 工具 get_requirement（includeComments=true）或 CLI 命令 vspace show req ${arg} --include-comments 读取需求、子任务和讨论，沿关联 ID 查看所属 Topic，用 get_history 核对变更，概括进展和待办。`;
  }
  return `请梳理 ${node}，用 MCP 工具 get_${type} 或 CLI 命令 vspace show ${type} ${arg} 读取详情，沿关联 ID 查看 Topic、需求和任务，再用 list_comments 和 get_history 核对讨论与变更，概括进展和待办。`;
}
