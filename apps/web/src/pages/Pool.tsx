import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RelativeTime } from '../components/RelativeTime';

import type { Row } from '../components/shared';
import {
  states,
  useData,
  useAction,
  Quick,
  Status,
  UserAvatar,
  Badge,
  ErrorBox,
  PageTitle,
  Board,
} from '../components/shared';

export function Pool({ globalTags }: { globalTags: string[] }) {
  const [tab, setTab] = useState('未归类');
  const [board, setBoard] = useState(false);
  const [closed, setClosed] = useState(false);
  const [filter, setFilter] = useState('');
  const [priority, setPriority] = useState('');
  const [topic, setTopic] = useState('');
  const [owner, setOwner] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [sort, setSort] = useState('updatedAt');
  const [descending, setDescending] = useState(true);
  const a = useAction();
  const isTask = ['零散任务', '全部任务'].includes(tab);
  const kind = isTask ? 'task' : 'requirement';
  const { data, error } = useData(
    `/api/${kind}?includeClosed=${closed}&tags=${globalTags.join(',')}`,
  );
  const topics = useData('/api/topic');
  const users = useData('/api/users');
  const sortValue = (item: Row) => {
    if (sort === 'topicId') return ((topics.data as Row[]) || []).find((t) => t.id === item.topicId)?.title || '';
    if (sort === 'ownerId') return ((users.data as Row[]) || []).find((u) => u.id === (item.ownerId || item.assigneeId))?.name || '';
    return item[sort] || '';
  };
  const items = ((data as Row[]) || [])
    .filter(
      (n) =>
        (tab !== '未归类' || !n.topicId) &&
        (tab !== '待排期' || n.status === '待排期') &&
        (tab !== '零散任务' || (!n.topicId && !n.requirementId)) &&
        (!filter || n.status === filter) &&
        (!priority || n.priority === priority) &&
        (!topic || (topic === 'none' ? !n.topicId : n.topicId === topic)) &&
        (!owner ||
          (owner === 'none'
            ? !(n.ownerId || n.assigneeId)
            : (n.ownerId || n.assigneeId) === owner)),
    )
    .sort(
      (a, b) =>
        String(sortValue(a)).localeCompare(String(sortValue(b)), 'zh-CN') * (descending ? -1 : 1),
    );
  const sortBy = (key: string) => {
    if (sort === key) setDescending(!descending);
    else {
      setSort(key);
      setDescending(false);
    }
  };
  return (
    <>
      <PageTitle title="需求池" subtitle="收集待归类、待排期和随手记录的工作" />
      <div className="tabs">
        {['未归类', '待排期', '零散任务', '全部需求', '全部任务'].map((x) => (
          <button
            className={tab === x ? 'active' : ''}
            onClick={() => {
              setTab(x);
              setSelected([]);
            }}
            key={x}
          >
            {x}
          </button>
        ))}
      </div>
      <Quick kind={kind} />
      <div className="filters">
        <select aria-label="筛选状态" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">全部状态</option>
          {states[kind].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select aria-label="筛选优先级" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">全部优先级</option>
          {['P0', 'P1', 'P2', 'P3'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select aria-label="筛选 Topic" value={topic} onChange={(e) => setTopic(e.target.value)}>
          <option value="">全部 Topic</option>
          <option value="none">无 Topic</option>
          {((topics.data as Row[]) || []).map((t) => (
            <option value={t.id} key={t.id}>
              {t.title}
            </option>
          ))}
        </select>
        <select aria-label="筛选负责人" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">全部负责人</option>
          <option value="none">无负责人</option>
          {((users.data as Row[]) || []).map((u) => (
            <option value={u.id} key={u.id}>
              {u.name}
            </option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />{' '}
          显示已取消
        </label>
        <div className="view-switch" aria-label="显示方式">
          <button type="button" aria-pressed={!board} className={!board ? 'active' : ''} onClick={() => setBoard(false)}>列表视图</button>
          <button type="button" aria-pressed={board} className={board ? 'active' : ''} onClick={() => setBoard(true)}>看板视图</button>
        </div>
      </div>
      <ErrorBox error={error} />
      {board ? (
        <Board items={items} kind={kind} />
      ) : (
        <>
          {selected.length > 0 && (
            <div className="batch">
              <span>选择事项以批量归类</span>
              <select
                aria-label="批量归入 Topic"
                value=""
                onChange={async (e) => {
                  if (e.target.value && selected.length) {
                    for (const id of selected)
                      await a.mutateAsync({
                        path: `/api/${kind}/${id}`,
                        method: 'PATCH',
                        data: { topicId: e.target.value === 'none' ? null : e.target.value },
                      });
                    setSelected([]);
                  }
                }}
              >
                <option value="">归入 Topic（已选 {selected.length}）</option>
                <option value="none">无 Topic</option>
                {((topics.data as Row[]) || []).map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="pool-table" role="table" aria-label="事项列表">
            <div className="pool-row pool-header" role="row">
              <span></span>
              {[
                ['title', '标题'],
                ['type', '类型'],
                ['topicId', 'Topic'],
                ['ownerId', '负责人'],
                ['priority', '优先级'],
                ['status', '状态'],
                ['planEnd', '预计上线'],
                ['updatedAt', '更新时间'],
              ].map(([key, label]) => (
                <button className="text" key={key} onClick={() => sortBy(key)}>
                  {label}
                  {sort === key ? (descending ? ' ↓' : ' ↑') : ''}
                </button>
              ))}
            </div>
            {items.map((n) => (
              <div className="pool-row" role="row" key={n.id}>
                <input
                  type="checkbox"
                  aria-label={`选择${n.title}`}
                  checked={selected.includes(n.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, n.id] : selected.filter((x) => x !== n.id),
                    )
                  }
                />
                <Link className="row-title" to={`/${n.kind}/${n.id}`}>
                  {n.title}
                </Link>
                <span>{n.type || (n.kind === 'task' ? '任务' : '需求')}</span>
                <span>
                  {((topics.data as Row[]) || []).find((t) => t.id === n.topicId)?.title ||
                    '未归类'}
                </span>
                <span>
                  <UserAvatar id={n.ownerId || n.assigneeId} />
                </span>
                <span>
                  <Badge>{n.priority || '—'}</Badge>
                </span>
                <Status n={n} />
                <span>{n.planEnd || '—'}</span>
                <RelativeTime value={n.updatedAt} />
              </div>
            ))}
          </div>
          {!items.length && (
            <p className="empty panel">还没有符合条件的事项，调整筛选或新建一项。</p>
          )}
        </>
      )}
    </>
  );
}
