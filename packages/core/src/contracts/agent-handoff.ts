import { NODE_TYPE_LABELS, type NodeType } from './enums.ts';

/** 消息卡片和节点详情使用同一段可直接交给 Agent 的只读请求。 */
export function buildAgentHandoffPrompt(type: NodeType, id: string, title: string, url: string): string {
  // 普通节点 ID 可直接复制，含特殊字符的 ID 按单个 shell 参数引用。
  const arg = /^[a-zA-Z0-9_-]+$/.test(id) ? id : "'" + id.replaceAll("'", "'\\''") + "'";
  const node = `VSpace ${NODE_TYPE_LABELS[type]}「${title}」（${url}）`;
  const kind = type === 'requirement' ? 'req' : type;
  const withDiscussion = type === 'requirement' || type === 'task';
  const command = `vspace show ${kind} ${arg}${withDiscussion ? ' --include-comments' : ''}`;
  return `请梳理 ${node}。先用 ${command} 读取原事项，再沿关联 ID 核对相关事项与变更，概括已确认的进展和下一步。此次仅读取。`;
}
