import { useState } from 'react';
import { Link } from 'react-router-dom';

import type { Row } from '../components/shared';
import { useData, date, url, Name, Quick, Badge, ErrorBox, PageTitle } from '../components/shared';

export function Topics() {
  const { data, error } = useData('/api/topic?includeClosed=true');
  const [show, setShow] = useState(false);
  return (
    <>
      <PageTitle title="Topics" subtitle="按方向组织团队的需求和零散任务" />
      <Quick kind="topic" />
      <label className="check">
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />{' '}
        显示已归档
      </label>
      <ErrorBox error={error} />
      <div className="cards">
        {((data as Row[]) || [])
          .filter((n) => show || !n.archived)
          .map((n) => (
            <Link className="topic-card" key={n.id} to={url(n)}>
              <div className="topic-icon">◈</div>
              <h2>{n.title}</h2>
              <p>{n.description || '暂无说明'}</p>
              <div className="meta">
                负责人 <Name id={n.ownerId} /> · 活动于 {date(n.lastActivityAt)}
              </div>
              {n.archived && <Badge>已归档</Badge>}
            </Link>
          ))}
      </div>
    </>
  );
}
