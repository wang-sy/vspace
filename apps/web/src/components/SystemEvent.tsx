import { Link } from 'react-router-dom';
import { useData } from '../hooks/data';
import type { Row } from './shared';

const fieldNames: Record<string, string> = {
  title: '标题',
  description: '描述',
  status: '状态',
  type: '类型',
  priority: '优先级',
  ownerId: '负责人',
  assigneeId: '执行人',
  reviewerId: '验收人',
  participantIds: '参与人',
  topicId: 'Topic',
  requirementId: '所属需求',
  planStart: '计划开始',
  planEnd: '预计完成',
  blockedReason: '阻塞原因',
  conclusion: '结论',
  chatId: '飞书群',
  tags: '标签',
  archived: '归档状态',
  link: '关联',
};

export function SystemEvent({ event, node }: { event: Row; node: Row }) {
  const users = useData('/api/users');
  const topics = useData('/api/topic');
  const requirements = useData('/api/requirement');
  const tasks = useData('/api/task');
  const ideas = useData('/api/idea');
  const tags = useData('/api/tags');
  const payload = event.payload || {};
  const field = String(payload.field || '');
  const userList = (users.data as Row[] | undefined) || [];
  const nodes = [topics.data, requirements.data, tasks.data, ideas.data].flatMap((x) =>
    Array.isArray(x) ? x : [],
  );
  const tagList = (tags.data as Row[] | undefined) || [];
  const actor =
    userList.find((u) => u.id === payload.actor)?.name ||
    (payload.actor === 'system' ? '系统' : '团队成员');
  const display = (value: unknown): string => {
    if (value == null || value === '') return '未设置';
    if (Array.isArray(value)) return value.map(display).join('、') || '未设置';
    if (typeof value === 'boolean') return value ? '是' : '否';
    if (typeof value !== 'string' && typeof value !== 'number') return '已更新';
    const text = String(value);
    if (['ownerId', 'assigneeId', 'reviewerId', 'participantIds'].includes(field))
      return userList.find((u) => u.id === text)?.name || '团队成员';
    if (['topicId', 'requirementId', 'link'].includes(field))
      return nodes.find((n) => n.id === text)?.title || '相关事项';
    if (field === 'tags') return tagList.find((t) => t.id === text)?.name || '标签';
    return text;
  };
  let action = '更新了事项';
  if (field === 'blocked') action = payload.newValue ? '标记了阻塞' : '解除了阻塞';
  else if (fieldNames[field])
    action = `将${fieldNames[field]}从 ${display(payload.oldValue)} 改为 ${display(payload.newValue)}`;
  const source = event.nodeId !== node.id ? nodes.find((n) => n.id === event.nodeId) : null;
  return (
    <div className="system-event" id={`comment-${event.id}`}>
      <span aria-hidden="true">•</span>{' '}
      {source && (
        <>
          <Link to={`/${source.kind}/${source.id}`}>
            {source.kind === 'task' ? '任务' : '事项'}「{source.title}」
          </Link>{' '}
          ·{' '}
        </>
      )}
      {actor} {action}
      {payload.reason && `（${payload.reason}）`}
      <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('zh-CN')}</time>
    </div>
  );
}
