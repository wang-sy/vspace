import { useState } from 'react';
import { Link } from 'react-router-dom';

import type { Row } from '../components/shared';
import { labels, useData, date, Name, Panel, ErrorBox, PageTitle } from '../components/shared';

export function Decisions() {
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState('');
  const [tag, setTag] = useState('');
  const [person, setPerson] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = new URLSearchParams(
    Object.entries({ q, topicId: topic, tagId: tag, decisionBy: person, from, to }).filter(
      ([, v]) => v,
    ),
  );
  const { data, error } = useData('/api/decisions?' + query);
  const topics = useData('/api/topic');
  const tags = useData('/api/tags');
  const users = useData('/api/users');
  return (
    <>
      <PageTitle title="决策记录" subtitle="回看每一次决定，以及它发生的上下文" />
      <div className="filters">
        <input placeholder="搜索决策" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={topic} onChange={(e) => setTopic(e.target.value)}>
          <option value="">全部 Topic</option>
          {((topics.data as Row[]) || []).map((x) => (
            <option value={x.id} key={x.id}>
              {x.title}
            </option>
          ))}
        </select>
        <select value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">全部标签</option>
          {((tags.data as Row[]) || []).map((x) => (
            <option value={x.id} key={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <select value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">全部决策人</option>
          {((users.data as Row[]) || []).map((x) => (
            <option value={x.id} key={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <input
          aria-label="开始日期"
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <input
          aria-label="结束日期"
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <ErrorBox error={error} />
      <Panel title="决策时间线">
        {((data as Row[]) || []).map((c) => (
          <div className="decision-row" key={c.id}>
            <div className="meta">
              {date(c.decisionAt)} ·{' '}
              {c.decisionBy.map((id: string) => (
                <Name key={id} id={id} />
              ))}{' '}
              · {labels[c.nodeKind]} {c.supersededBy && ' · 已被取代'}
            </div>
            <Link to={`/${c.nodeKind}/${c.nodeId}#comment-${c.id}`}>{c.content}</Link>
          </div>
        ))}
        {!((data as Row[]) || []).length && <p className="empty">暂无决策</p>}
      </Panel>
    </>
  );
}
