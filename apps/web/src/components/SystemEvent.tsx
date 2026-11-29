import { Link } from 'react-router-dom';
import { RelativeTime } from './RelativeTime';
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
  requirement: '需求',
  planStart: '计划开始',
  planEnd: '预计完成',
  blockedReason: '阻塞原因',
  conclusion: '结论',
  chatId: '飞书群',
  tags: '标签',
  archived: '归档状态',
  link: '关联',
};
const kinds: Record<string, string> = {
  topic: 'Topic',
  requirement: '需求',
  task: '任务',
  idea: '想法',
};

export function SystemEvent({ event, node }: { event: Row; node: Row }) {
  const users = useData('/api/users');
  const topics = useData('/api/topic?includeClosed=true');
  const requirements = useData('/api/requirement?includeClosed=true');
  const tasks = useData('/api/task?includeClosed=true');
  const ideas = useData('/api/idea?includeClosed=true');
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
  const display = (value: unknown): React.ReactNode => {
    if (value == null || value === '') return '未设置';
    if (Array.isArray(value))
      return value.length
        ? value.map((v, i) => (
            <span key={i}>
              {i > 0 && '、'}
              {display(v)}
            </span>
          ))
        : '未设置';
    if (typeof value === 'boolean') return value ? '已归档' : '未归档';
    if (typeof value !== 'string' && typeof value !== 'number') return '已更新';
    const text = String(value);
    if (['ownerId', 'assigneeId', 'reviewerId', 'participantIds'].includes(field))
      return userList.find((u) => u.id === text)?.name || '团队成员';
    if (['topicId', 'requirementId', 'requirement', 'link'].includes(field)) {
      const target = nodes.find((n) => n.id === text);
      return target ? (
        <Link to={`/${target.kind}/${target.id}`}>
          {kinds[target.kind] || '事项'}「{target.title}」
        </Link>
      ) : (
        '相关事项'
      );
    }
    if (field === 'tags') return tagList.find((t) => t.id === text)?.name || '标签';
    if (text === 'active') return '进行中';
    if (text === 'archived') return '已归档';
    if (/^(example:|dev:)|^[\da-f]{8}-[\da-f-]{27,}$/i.test(text)) return '相关事项';
    return text;
  };
  const source = event.nodeId !== node.id ? nodes.find((n) => n.id === event.nodeId) : null;
  const reason =
    typeof payload.reason === 'string' &&
    !/^[\da-f-]{36}$/i.test(payload.reason) &&
    !/任务 [\da-f-]{36}/i.test(payload.reason)
      ? payload.reason
      : '';
  return (
    <div className="system-event" id={`comment-${event.id}`}>
      <span aria-hidden="true">•</span>{' '}
      {source && (
        <>
          <Link to={`/${source.kind}/${source.id}`}>
            {kinds[source.kind] || '事项'}「{source.title}」
          </Link>{' '}
          ·{' '}
        </>
      )}
      {actor}{' '}
      {field === 'created' ? (
        <>创建了{kinds[event.nodeKind || node.kind] || '事项'}</>
      ) : field === 'blocked' ? (
        <>
          {payload.newValue ? '标记了阻塞' : '解除了阻塞'}
          {payload.newValue && reason ? `：${reason}` : ''}
        </>
      ) : field === 'link' ? (
        <>
          {payload.newValue ? '关联了 ' : '取消关联 '}
          {display(payload.newValue || payload.oldValue)}
        </>
      ) : fieldNames[field] ? (
        <>
          将{fieldNames[field]}从 {display(payload.oldValue)} 改为 {display(payload.newValue)}
        </>
      ) : (
        '更新了事项'
      )}
      {reason && field !== 'blocked' && `（${reason}）`} <RelativeTime value={event.createdAt} />
    </div>
  );
}
