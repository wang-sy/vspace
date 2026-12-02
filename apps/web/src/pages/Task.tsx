import { AgentHandoff } from '../components/AgentHandoff.tsx';
import { Members, memberPayload } from '../components/Members.tsx';
// 任务详情：完整页面。
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { TaskDetail } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useUpdate, type Patch } from '../lib/hooks.ts';
import { fullTime, relativeTime } from '../lib/time.ts';
import { CommentStream } from '../components/Comments.tsx';
import { FeishuChat } from '../components/FeishuChat.tsx';
import { useReasonDialog } from '../components/Dialog.tsx';
import {
  DatePicker,
  PriorityPicker,
  RequirementPicker,
  StatusPicker,
  TagPicker,
  TopicPicker,
  TypePicker,
} from '../components/pickers.tsx';
import { Button, ErrorState, Loading, Prop, Section, UserChip } from '../components/ui.tsx';
import {
  BlockedBanner,
  Breadcrumb,
  DetailLayout,
  EditableTitle,
  LinkedNodes,
  SideBlock,
  StatusHistory,
  TextBlock,
  useBlockControl,
} from './detail.tsx';

export function TaskPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['task', id], queryFn: () => api.get<TaskDetail>(`/api/tasks/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <TaskView t={q.data} />;
}

function TaskView({ t }: { t: TaskDetail }) {
  const update = useUpdate('tasks', t.id);
  const save = (patch: Patch) => update.mutate(patch);
  const block = useBlockControl(t.blocked, save);
  const [ask, reasonDialog] = useReasonDialog();

  const changeStatus = (status: string) => {
    if (status === 'cancelled') {
      ask({
        title: '取消任务',
        label: '为什么取消？（可选）',
        confirm: '取消任务',
        danger: true,
        onSubmit: (reason) => save({ status, reason: reason || undefined }),
      });
    } else save({ status });
  };

  const crumbs: { label: string; to?: string }[] = [];
  if (t.topic) crumbs.push({ label: t.topic.name, to: `/topics/${t.topic.id}?tab=tasks` });
  else crumbs.push({ label: '未归类', to: '/unclassified' });
  if (t.requirement) crumbs.push({ label: t.requirement.title, to: `/requirements/${t.requirement.id}` });
  crumbs.push({ label: '任务' });

  const header = (
    <>
      <Breadcrumb items={crumbs} action={<AgentHandoff type="task" id={t.id} title={t.title} />} />
      <EditableTitle value={t.title} onSave={(title) => save({ title })} />
      <div className="mt-1 mb-5 text-[13px] text-ink-3">
        {t.createdBy?.name ?? '系统'} 创建于 <span title={fullTime(t.createdAt)}>{relativeTime(t.createdAt)}</span>
        {t.createdVia === 'agent' && <span className="ml-1">· 通过 Agent</span>}
      </div>
    </>
  );

  const main = (
    <>
      {t.blocked && <BlockedBanner reason={t.blockedReason} at={t.blockedAt} onClear={() => save({ blocked: false })} />}
      {t.status === 'to_review' && t.reviewers.length > 0 && (
        <div className="mb-4 rounded-lg border border-primary-100 bg-primary-50 px-3 py-2.5 text-sm text-primary-700">
          等待 {t.reviewers.map((u) => u.name).join('、')} 验收
        </div>
      )}
      <Section title="描述">
        <TextBlock value={t.description} onSave={(description) => save({ description })} emptyText="补充做法、注意事项或验收方式" placeholder="支持 Markdown" />
      </Section>
      <CommentStream type="task" id={t.id} />
    </>
  );

  const side = (
    <div className="rounded-lg border border-line bg-white p-4 lg:border-0 lg:bg-transparent lg:p-0">
      <SideBlock title="飞书群"><FeishuChat key={t.id} kind="tasks" id={t.id} name={t.title} chatId={t.chatId} /></SideBlock>
      <SideBlock>
        <Members type="task" value={t.members} onChange={(members) => update.mutateAsync({ members: memberPayload(members) })} />
      </SideBlock>
      <SideBlock>
        <Prop label="状态">
          <StatusPicker type="task" value={t.status} onChange={changeStatus} />
        </Prop>
        <Prop label="优先级">
          <PriorityPicker value={t.priority} onChange={(priority) => save({ priority })} />
        </Prop>
        <Prop label="类型">
          <TypePicker kind="task" value={t.type} onChange={(type) => save({ type })} />
        </Prop>
        <Prop label="计划开始">
          <DatePicker value={t.plannedStartDate} onChange={(plannedStartDate) => save({ plannedStartDate })} />
        </Prop>
        <Prop label="截止">
          <DatePicker value={t.dueDate} onChange={(dueDate) => save({ dueDate })} warnOverdue={t.status !== 'done' && t.status !== 'cancelled'} />
        </Prop>
        <Prop label="标签">
          <TagPicker value={t.tags} onChange={(tags) => save({ tags })} />
        </Prop>
      </SideBlock>
      <SideBlock>
        <Prop label="所属需求">
          <RequirementPicker value={t.requirement} topicId={t.topic?.id} onChange={(requirementId) => save({ requirementId })} />
        </Prop>
        {!t.requirement && (
          <Prop label="Topic">
            <TopicPicker value={t.topic} empty="不挂 Topic" onChange={(topicId) => save({ topicId })} />
          </Prop>
        )}
      </SideBlock>
      <SideBlock>
        <Button size="sm" variant={t.blocked ? 'secondary' : 'ghost'} icon="alert" onClick={block.toggle}>
          {t.blocked ? '解除阻塞' : '标记阻塞'}
        </Button>
      </SideBlock>
      {t.links.length > 0 && (
        <SideBlock title="关联">
          <LinkedNodes self={{ type: 'task', id: t.id }} links={t.links} />
        </SideBlock>
      )}
      <SideBlock title="状态记录">
        <StatusHistory items={t.statusHistory} kind="task" />
      </SideBlock>
      {t.createdBy && (
        <SideBlock title="创建人">
          <UserChip user={t.createdBy} />
        </SideBlock>
      )}
    </div>
  );

  return (
    <>
      <DetailLayout header={header} main={main} side={side} />
      {block.dialog}
      {reasonDialog}
    </>
  );
}
