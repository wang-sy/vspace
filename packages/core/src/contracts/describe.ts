// 把系统事件翻译成给人看的中文句子。网页时间线和 IM 通知共用。
import type { FieldChange, FieldValue, NodeRef, SystemEvent } from './dto.ts';
import {
  FIELD_LABELS,
  NODE_TYPE_LABELS,
  PRIORITY_LABELS,
  REQUIREMENT_TYPE_LABELS,
  TASK_TYPE_LABELS,
  statusLabel,
  type NodeType,
  type Priority,
} from './enums.ts';

type Named = { id: string; name: string };

const isNamed = (v: FieldValue): v is Named => !!v && typeof v === 'object' && !Array.isArray(v);
const namedList = (v: FieldValue): Named[] => (Array.isArray(v) ? v : []);
const quote = (text: string) => `「${text}」`;
const joinNames = (list: Named[]) => list.map((n) => n.name).join('、');

export const nodeTitle = (node: NodeRef) => `${NODE_TYPE_LABELS[node.type]}${quote(node.title)}`;

function plain(field: string, value: FieldValue, nodeType: NodeType): string {
  if (value === null || value === '') return '未设置';
  if (isNamed(value)) return value.name;
  if (Array.isArray(value)) return joinNames(value) || '无';
  if (field === 'status') return statusLabel(nodeType, String(value));
  if (field === 'priority') return PRIORITY_LABELS[value as Priority] ?? '其他';
  if (field === 'type') {
    const labels: Record<string, string> =
      nodeType === 'task' ? TASK_TYPE_LABELS : REQUIREMENT_TYPE_LABELS;
    return labels[String(value)] ?? '其他';
  }
  return String(value);
}

/** 一个字段变化的描述，例如\"把状态从「进行中」改为「待验收」\"。 */
export function describeChange(change: FieldChange, nodeType: NodeType): string {
  const { field, from, to } = change;
  const label = FIELD_LABELS[field] ?? '信息';
  if (!FIELD_LABELS[field] && field !== 'allTasksClosed' && field !== 'members') return '更新了信息';
  switch (field) {
    case 'allTasksClosed':
      return to ? '任务已全部结束，可确认是否完成需求' : '任务不再全部结束';
    case 'blocked':
      return to ? `标记为阻塞：${String(to)}` : '解除了阻塞';
    case 'description':
      return '更新了描述';
    case 'conclusion':
      return to ? '更新了结论' : '清空了结论';
    case 'archived':
      return to ? '归档了' : '取消了归档';
    case 'chatId':
      return to ? '绑定了群' : '解绑了群';
    case 'title':
    case 'name':
      return `把${label}改为${quote(String(to ?? ''))}`;
    case 'topic':
      return isNamed(to) ? `归入 Topic${quote(to.name)}` : '移出了 Topic，改为未归类';
    case 'requirement':
      return isNamed(to) ? `挂到需求${quote(to.name)}下` : '不再属于任何需求';
    case 'owner':
    case 'assignee':
    case 'reviewer':
      return isNamed(to) ? `把${label}设为 ${to.name}` : `移除了${label}`;
    case 'members':
      return `更新了成员：${plain(field, from, nodeType)} → ${plain(field, to, nodeType)}`;
    case 'participants':
    case 'tags': {
      const before = namedList(from);
      const after = namedList(to);
      const added = after.filter((a) => !before.some((b) => b.id === a.id));
      const removed = before.filter((b) => !after.some((a) => a.id === b.id));
      const parts: string[] = [];
      if (added.length) parts.push(`添加了${label} ${joinNames(added)}`);
      if (removed.length) parts.push(`移除了${label} ${joinNames(removed)}`);
      return parts.join('，') || `更新了${label}`;
    }
    default:
      if (from === null || from === '') return `把${label}设为${quote(plain(field, to, nodeType))}`;
      if (to === null || to === '') return `清除了${label}`;
      return `把${label}从${quote(plain(field, from, nodeType))}改为${quote(plain(field, to, nodeType))}`;
  }
}

/** 整条系统事件的描述（不含操作人），多个变化用\"；\"连接。 */
export function describeEvent(event: SystemEvent, nodeType: NodeType): string {
  switch (event.kind) {
    case 'created':
      return event.from ? `由${nodeTitle(event.from)}转来，创建了${NODE_TYPE_LABELS[nodeType]}` : `创建了${NODE_TYPE_LABELS[nodeType]}`;
    case 'linked':
      return `关联了${nodeTitle(event.target)}`;
    case 'unlinked':
      return `取消关联${nodeTitle(event.target)}`;
    case 'converted':
      return `转成了需求 ${event.requirements.map((r) => quote(r.title)).join('、')}`;
    case 'changed': {
      let text = event.changes.map((c) => describeChange(c, nodeType)).join('；');
      if (event.triggeredBy) text = `随${nodeTitle(event.triggeredBy)}的变化自动${text}`;
      if (event.reason) text += `（原因：${event.reason}）`;
      return text;
    }
  }
}
