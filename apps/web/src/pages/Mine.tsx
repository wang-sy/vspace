import { useState } from 'react';
import type { MemberRef } from '@vspace/core/contracts';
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
  const [duty, setDuty] = useState('all');
  const tab = params.get('tab') === 'team' ? 'team' : 'me';
  const me = useMe();
  const q = useMyItems();
  const quick = useQuickCreate();
  const d = q.data;
  const matchesDuty = (members: MemberRef[]) => duty === 'all' || members.some((m) => m.user.id === me.data?.id && m.duty === duty);
  const tasks = d?.doingTasks.filter((item) => matchesDuty(item.members)) ?? [];
  const requirements = d?.ownedRequirements.filter((item) => matchesDuty(item.members)) ?? [];
  const review = d?.toReview.filter((item) => matchesDuty(item.members)) ?? [];
  const blocked = d ? [...d.blocked.requirements, ...d.blocked.tasks].filter((item) => matchesDuty(item.members)) : [];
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
          {review.length > 0 && (
            <Section title="待我验收" count={review.length}>
              <TaskList items={review} />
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
          <label className="text-sm">我的职责： <select value={duty} onChange={(e) => setDuty(e.target.value)} className="rounded border border-line p-1"><option value="all">全部</option><option value="owner">负责 / 执行</option><option value="reviewer">验收</option><option value="member">关联</option></select></label>
          <Section title="与我相关的任务" count={tasks.length}>
            <TaskList items={tasks} empty="没有进行中的任务" />
            <MemberDuties items={tasks} userId={me.data?.id} type="task" />
          </Section>
          <Section title="与我相关的需求" count={requirements.length}>
            <RequirementList items={requirements} empty="没有相关需求" />
            <MemberDuties items={requirements} userId={me.data?.id} type="requirement" />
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

function MemberDuties({ items, userId, type }: { items: { id: string; title: string; members: MemberRef[] }[]; userId?: string; type: 'task' | 'requirement' }) {
  return <div className="mt-2 space-y-1 text-xs text-ink-3">{items.map((item) => <div key={item.id}>{item.title}：{item.members.filter((m) => m.user.id === userId).map((m) => `${m.duty === 'owner' ? (type === 'task' ? '执行人' : '负责人') : m.duty === 'reviewer' ? '验收人' : '关联人'}${m.role ? ` · ${m.role}` : ''}`).join('、')}</div>)}</div>;
}
