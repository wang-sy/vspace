import { useState } from 'react';

import type { Row } from '../components/shared';
import { states, useData, Quick, Rows, Panel, ErrorBox, PageTitle } from '../components/shared';

export function Ideas({ globalTags }: { globalTags: string[] }) {
  const [show, setShow] = useState(false);
  const [status, setStatus] = useState('');
  const { data, error } = useData(`/api/idea?includeClosed=${show}&tags=${globalTags.join(',')}`);
  return (
    <>
      <PageTitle title="想法池" subtitle="先记录，再一起讨论和形成结论" />
      <Quick kind="idea" />
      <div className="filters">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">待讨论与讨论中</option>
          <option value="all">全部状态</option>
          {states.idea.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />{' '}
          显示已关闭
        </label>
      </div>
      <ErrorBox error={error} />
      <Panel title="想法">
        <Rows
          items={((data as Row[]) || []).filter(
            (n) =>
              status === 'all' ||
              (status ? n.status === status : ['待讨论', '讨论中'].includes(n.status)),
          )}
        />
      </Panel>
    </>
  );
}
