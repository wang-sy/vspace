import { AgentHandoff } from '../components/AgentHandoff.tsx';
import { Members, memberPayload } from '../components/Members.tsx';
// 需求详情：完整页面。左侧描述、任务和讨论，右侧属性。
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import type { RequirementDetail, RequirementStatus } from '@vspace/core/contracts';
import { useFinishRequirements } from '../components/FinishRequirement.tsx';
import { FeishuChat } from '../components/FeishuChat.tsx';
import { NODE_TYPE_LABELS, REQUIREMENT_SHIPPING, REQUIREMENT_STATUS_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useUpdate, type Patch } from '../lib/hooks.ts';
import { fullTime, relativeTime } from '../lib/time.ts';
import { CommentStream } from '../components/Comments.tsx';
import { useReasonDialog } from '../components/Dialog.tsx';
import { NodeLink, RestrictedSourceSummary } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import {
  DatePicker,
  PriorityPicker,
  StatusPicker,
  TagPicker,
  TopicPicker,
  TypePicker,
} from '../components/pickers.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { TaskList } from '../components/rows.tsx';
import { CompactList } from '../components/CompactList.tsx';
import { DETAIL_TASK_PAGE_THRESHOLD } from '../components/Pagination.tsx';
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

export function RequirementPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['requirement', id], queryFn: () => api.get<RequirementDetail>(`/api/requirements/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <RequirementView r={q.data} />;
}

function RequirementView({ r }: { r: RequirementDetail }) {
  const update = useUpdate('requirements', r.id);
  const save = (patch: Patch) => update.mutate(patch);
  const [ask, reasonDialog] = useReasonDialog();
  const block = useBlockControl(r.blocked, save);
  const quick = useQuickCreate();
  const finishControl = useFinishRequirements();
  const openTasks = r.tasks.filter((t) => !['done', 'cancelled'].includes(t.status)).length;
  const evidence = r.evidenceSources ?? [];
  const detailedSources = evidence.filter(source => !source.restricted || source.type !== '历史来源' || source.at);
  const [dismissFinish, setDismissFinish] = useState(false);

  const changeStatus = (status: string) => {
    if (status === 'done') { finishControl.finish([r.id], openTasks); return; }
    if (status === 'paused' || status === 'cancelled') {
      const open = r.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length;
      ask({
        title: status === 'paused' ? '暂停需求' : '取消需求',
        label: status === 'paused' ? '为什么暂停？' : '为什么取消？',
        placeholder: '原因会记录在动态里，方便以后回溯',
        required: true,
        danger: status === 'cancelled',
        confirm: status === 'paused' ? '暂停' : open ? `取消需求和 ${open} 个未完成任务` : '取消需求',
        onSubmit: (reason) => save({ status, reason }),
      });
    } else save({ status });
  };

  const changeDue = (dueDate: string | null) => {
    if (r.dueDate && dueDate && dueDate > r.dueDate) {
      ask({
        title: '推迟上线日期',
        label: '推迟原因（可选）',
        placeholder: '例如：联调发现接口需要调整',
        confirm: '保存',
        onSubmit: (reason) => save({ dueDate, reason: reason || undefined }),
      });
    } else save({ dueDate });
  };

  const crumbs = [
    r.topic ? { label: r.topic.name, to: `/topics/${r.topic.id}?tab=requirements` } : { label: '未归类', to: '/unclassified' },
    { label: NODE_TYPE_LABELS.requirement },
  ];

  const header = (
    <>
      <Breadcrumb items={crumbs} action={<AgentHandoff type="requirement" id={r.id} title={r.title} />} />
      <EditableTitle value={r.title} onSave={(title) => save({ title })} />
      {!['done', 'cancelled'].includes(r.status) && <Button size="sm" onClick={() => finishControl.finish([r.id], openTasks)}>完成</Button>}
      {r.status === 'done' && <Button size="sm" onClick={() => save({ status: 'in_progress' })}>重新打开</Button>}
      {finishControl.dialog}
      <div className="mt-1 mb-5 text-[13px] text-ink-3">
        {r.createdBy?.name ?? '系统'} 创建于 <span title={fullTime(r.createdAt)}>{relativeTime(r.createdAt)}</span>
        {r.createdVia === 'agent' && <span className="ml-1">· 通过 Agent</span>}
      </div>
    </>
  );

  const main = (
    <>
      {!dismissFinish && !['done', 'cancelled'].includes(r.status) && r.tasks.length > 0 && openTasks === 0 && <div className="mb-4 rounded bg-amber-50 p-3 text-sm">任务已全部完成，是否完成该需求？ <button className="text-primary-600" onClick={() => finishControl.finish([r.id], 0)}>完成</button> <button onClick={() => setDismissFinish(true)}>还没完</button></div>}
      {r.blocked && <BlockedBanner reason={r.blockedReason} at={r.blockedAt} onClear={() => save({ blocked: false })} />}
      {r.openTasksAfterShipping > 0 && REQUIREMENT_SHIPPING.includes(r.status) && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
          <Icon name="alert" size={16} />
          需求处于{REQUIREMENT_STATUS_LABELS[r.status]}，但还有 {r.openTasksAfterShipping} 个任务未完成。
        </div>
      )}
      <Section title="描述">
        <TextBlock value={r.description} onSave={(description) => save({ description })} emptyText="补充背景、目标和验收标准" placeholder="支持 Markdown" />
      </Section>
      <Section
        title="任务"
        count={r.tasks.length}
        action={
          <Button size="sm" variant="ghost" icon="plus" onClick={() => quick('task', { requirement: { type: 'requirement', id: r.id, title: r.title, status: r.status }, topic: r.topic })}>
            添加任务
          </Button>
        }
      >
        <TaskList items={r.tasks} showRequirement={false} empty="还没有拆分任务" paginate={r.tasks.length > DETAIL_TASK_PAGE_THRESHOLD} prioritizeActive />
      </Section>
      <CommentStream type="requirement" id={r.id} />
    </>
  );

  const side = (
    <div className="rounded-lg border border-line bg-white p-4 lg:border-0 lg:bg-transparent lg:p-0">
      <SideBlock title="飞书群"><FeishuChat key={r.id} kind="requirements" id={r.id} name={r.title} chatId={r.chatId} /></SideBlock>
      <SideBlock>
        <Members type="requirement" value={r.members} onChange={(members) => update.mutateAsync({ members: memberPayload(members) })} />
      </SideBlock>
      <SideBlock>
        <Prop label="状态">
          <StatusPicker type="requirement" value={r.status} onChange={changeStatus} />
        </Prop>
        <Prop label="优先级">
          <PriorityPicker value={r.priority} onChange={(priority) => save({ priority })} />
        </Prop>
        <Prop label="类型">
          <TypePicker kind="requirement" value={r.type} onChange={(type) => save({ type })} />
        </Prop>
        <Prop label="Topic">
          <TopicPicker value={r.topic} onChange={(topicId) => save({ topicId })} />
        </Prop>
        <Prop label="标签">
          <TagPicker value={r.tags} onChange={(tags) => save({ tags })} />
        </Prop>
      </SideBlock>
      <SideBlock>
        <Prop label="计划开始">
          <DatePicker value={r.plannedStartDate} onChange={(plannedStartDate) => save({ plannedStartDate })} />
        </Prop>
        <Prop label="预计上线">
          <DatePicker value={r.dueDate} onChange={changeDue} warnOverdue={r.status !== 'done' && r.status !== 'cancelled'} />
        </Prop>
        {r.delayCount > 0 && <div className="pl-[84px] text-[12px] text-amber-700">已推迟 {r.delayCount} 次</div>}
      </SideBlock>
      <SideBlock>
        <Button size="sm" variant={r.blocked ? 'secondary' : 'ghost'} icon="alert" onClick={block.toggle}>
          {r.blocked ? '解除阻塞' : '标记阻塞'}
        </Button>
      </SideBlock>
      {r.sourceIdeas.length > 0 && (
        <SideBlock title="来源想法">
          <ul className="space-y-1">
            {r.sourceIdeas.map((i) => (
              <li key={i.id} className="truncate text-sm">
                <NodeLink node={i} />
              </li>
            ))}
          </ul>
        </SideBlock>
      )}
      {r.links.length > 0 && (
        <SideBlock title="关联">
          <LinkedNodes self={{ type: 'requirement', id: r.id }} links={r.links} />
        </SideBlock>
      )}
      {evidence.length > 0 && (
        <SideBlock title="来源列表">
          {detailedSources.length > 0 && <CompactList items={detailedSources} render={source => (
            <span className="text-xs text-ink-3">{source.type}{source.at && ` · ${source.at.slice(0, 10)}`}{source.restricted && ' · 来源受限'}</span>
          )}/>}
          <RestrictedSourceSummary count={evidence.length - detailedSources.length}/>
        </SideBlock>
      )}
      {(r.evidencedHistory?.length ?? 0) > 0 && <SideBlock title="有证状态历史"><CompactList items={r.evidencedHistory ?? []} render={entry => <span className="text-xs text-ink-3">{entry.at ? entry.at.slice(0, 10) : '时间待核实'} · {REQUIREMENT_STATUS_LABELS[entry.status as RequirementStatus] ?? entry.status} · {entry.actorKind === 'manual' ? '人工操作' : '来源受限'}</span>}/></SideBlock>}
      <SideBlock title="状态记录">
        <StatusHistory items={r.statusHistory} kind="requirement" />
      </SideBlock>
      {r.createdBy && (
        <SideBlock title="创建人">
          <UserChip user={r.createdBy} />
        </SideBlock>
      )}
    </div>
  );

  return (
    <>
      <DetailLayout header={header} main={main} side={side} />
      {reasonDialog}
      {block.dialog}
    </>
  );
}

export type { RequirementStatus };
