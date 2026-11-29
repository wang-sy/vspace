import { useState } from 'react';

import type { Row } from '../components/shared';
import {
  states,
  useData,
  useAction,
  Quick,
  Rows,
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
  const a = useAction();
  const isTask = ['零散任务', '全部任务'].includes(tab);
  const kind = isTask ? 'task' : 'requirement';
  const { data, error } = useData(
    `/api/${kind}?includeClosed=${closed}&tags=${globalTags.join(',')}`,
  );
  const topics = useData('/api/topic');
  const users = useData('/api/users');
  const items = ((data as Row[]) || []).filter(
    (n) =>
      (tab !== '未归类' || !n.topicId) &&
      (tab !== '待排期' || n.status === '待排期') &&
      (tab !== '零散任务' || (!n.topicId && !n.requirementId)) &&
      (!filter || n.status === filter) &&
      (!priority || n.priority === priority) &&
      (!topic || (topic === 'none' ? !n.topicId : n.topicId === topic)) &&
      (!owner || (n.ownerId || n.assigneeId) === owner),
  );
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
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">全部状态</option>
          {states[kind].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">全部优先级</option>
          {['P0', 'P1', 'P2', 'P3'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={topic} onChange={(e) => setTopic(e.target.value)}>
          <option value="">全部 Topic</option>
          <option value="none">无 Topic</option>
          {((topics.data as Row[]) || []).map((t) => (
            <option value={t.id} key={t.id}>
              {t.title}
            </option>
          ))}
        </select>
        <select value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">全部负责人</option>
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
        <button className="secondary" onClick={() => setBoard(!board)}>
          {board ? '列表视图' : '看板视图'}
        </button>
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
          {items.map((n) => (
            <div className="select-row" key={n.id}>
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
              <Rows items={[n]} />
            </div>
          ))}
          {!items.length && <p className="empty panel">暂无内容</p>}
        </>
      )}
    </>
  );
}
