// 想法池列表。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { IdeaSummary } from '@vspace/core/contracts';
import { isIdeaClosed } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useMe } from '../lib/hooks.ts';
import { Page } from '../components/Layout.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { IdeaList } from '../components/rows.tsx';
import { Button, EmptyState, ErrorState, Loading, PageHeader, Segmented } from '../components/ui.tsx';

type Filter = 'active' | 'mine' | 'closed';

export function IdeasPage() {
  const [filter, setFilter] = useState<Filter>('active');
  const me = useMe();
  const quick = useQuickCreate();
  const q = useQuery({ queryKey: ['ideas', 'all'], queryFn: () => api.get<IdeaSummary[]>('/api/ideas', { includeClosed: true, limit: 200 }) });
  const all = q.data ?? [];
  const items = all.filter((i) =>
    filter === 'closed' ? isIdeaClosed(i.status) : filter === 'mine' ? i.proposer?.id === me.data?.id : !isIdeaClosed(i.status),
  );
  return (
    <Page>
      <PageHeader
        title="想法池"
        meta="还没成形的点子先放这里，讨论出结论后再转成需求。"
        actions={
          <Button variant="primary" icon="plus" onClick={() => quick('idea')}>
            提个想法
          </Button>
        }
      />
      <div className="mb-3">
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'active', label: '未结束' },
            { value: 'mine', label: '我提的' },
            { value: 'closed', label: '已结束' },
          ]}
        />
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <IdeaList
          items={items}
          empty={
            <EmptyState
              icon="idea"
              title={filter === 'closed' ? '还没有结束的想法' : filter === 'mine' ? '你还没提过想法' : '想法池是空的'}
              hint={filter === 'closed' ? '转成需求或关闭的想法会出现在这里。' : '有什么值得做的？写一句话就行。'}
              action={filter !== 'closed' && <Button icon="plus" onClick={() => quick('idea')}>提个想法</Button>}
            />
          }
        />
      )}
    </Page>
  );
}
