import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RelativeTime } from '../components/RelativeTime';

import type { Row } from '../components/shared';
import { useData, url, UserAvatar, Quick, Badge, ErrorBox, PageTitle } from '../components/shared';

export function Topics() {
  const { data, error } = useData('/api/topic?includeClosed=true');
  const [show, setShow] = useState(false);
  const requirements = useData('/api/requirement?includeClosed=true');
  const tasks = useData('/api/task?includeClosed=true');
  return (
    <>
      <PageTitle title="Topic" subtitle="按方向组织团队的需求和零散任务" />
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
              <h2>{n.title}</h2>
              {n.description && <p>{n.description}</p>}
              <div className="meta">
                需求 {((requirements.data as Row[]) || []).filter((r) => r.topicId === n.id).length}{' '}
                · 进行中{' '}
                {
                  ((requirements.data as Row[]) || []).filter(
                    (r) => r.topicId === n.id && r.status === '进行中',
                  ).length
                }{' '}
                · 阻塞{' '}
                {
                  [
                    ...((requirements.data as Row[]) || []),
                    ...((tasks.data as Row[]) || []),
                  ].filter((r) => r.topicId === n.id && r.blocked).length
                }
              </div>
              <div className="meta">
                负责人 <UserAvatar id={n.ownerId} /> · 更新于 <RelativeTime value={n.lastActivityAt} />
              </div>
              {n.archived && <Badge>已归档</Badge>}
            </Link>
          ))}
      </div>
    </>
  );
}
