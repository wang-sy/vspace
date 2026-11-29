// 和我相关：待我验收、我在做的、我负责的需求、阻塞、@我、我提的想法；另有团队概况。
import { useSearchParams } from 'react-router-dom';
import { useMe } from '../lib/hooks.ts';
import { FeedComment } from '../components/feed.tsx';
import { Page, useMyItems } from '../components/Layout.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { BlockedList, IdeaList, RequirementList, TaskList } from '../components/rows.tsx';
import { Button, EmptyState, ErrorState, Loading, PageHeader, Section, Tabs } from '../components/ui.tsx';
import { TeamOverview } from './overview.tsx';

function greeting() {
  const h = new Date().getHours();
  return h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
}

export function MinePage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'team' ? 'team' : 'me';
  const me = useMe();
  const q = useMyItems();
  const quick = useQuickCreate();
  const d = q.data;
  const blocked = d ? [...d.blocked.requirements, ...d.blocked.tasks] : [];
  const nothing =
    d && !d.toReview.length && !d.doingTasks.length && !d.ownedRequirements.length && !blocked.length && !d.mentions.length && !d.ideas.length;

  return (
    <Page wide={tab === 'team'}>
      <PageHeader title={tab === 'me' ? `${greeting()}，${me.data?.name ?? ''}` : '团队概况'} meta={tab === 'me' ? '需要你处理的事都在这里。' : '所有 Topic 里正在推进的工作。'} />
      <div>
        <Tabs
          value={tab}
          onChange={(v) => setParams(v === 'team' ? { tab: 'team' } : {}, { replace: true })}
          tabs={[
            { value: 'me', label: '我的' },
            { value: 'team', label: '团队' },
          ]}
        />
      </div>
      {tab === 'team' ? (
        <TeamOverview />
      ) : q.isLoading ? (
        <Loading />
      ) : q.isError || !d ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : nothing ? (
        <EmptyState
          icon="check"
          title="暂时没有需要你处理的事"
          hint="被指派任务、需要你验收或有人 @ 你时，会出现在这里。"
          action={<Button icon="plus" onClick={() => quick('idea')}>提个想法</Button>}
        />
      ) : (
        <>
          {d.toReview.length > 0 && (
            <Section title="待我验收" count={d.toReview.length}>
              <TaskList items={d.toReview} />
            </Section>
          )}
          {blocked.length > 0 && (
            <Section title={<span className="text-red-700">阻塞中</span>} count={blocked.length}>
              <BlockedList items={blocked} />
            </Section>
          )}
          {d.mentions.length > 0 && (
            <Section title="@ 我的" count={d.mentions.length}>
              <div className="space-y-2">
                {d.mentions.map((c) => (
                  <FeedComment key={c.id} comment={c} />
                ))}
              </div>
            </Section>
          )}
          <Section title="我在做的任务" count={d.doingTasks.length}>
            <TaskList items={d.doingTasks} empty="没有进行中的任务" />
          </Section>
          <Section title="我负责的需求" count={d.ownedRequirements.length}>
            <RequirementList items={d.ownedRequirements} empty="没有负责中的需求" />
          </Section>
          {d.ideas.length > 0 && (
            <Section title="我提的想法" count={d.ideas.length}>
              <IdeaList items={d.ideas} />
            </Section>
          )}
        </>
      )}
    </Page>
  );
}
