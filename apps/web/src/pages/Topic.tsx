// Topic 页：概览 / 需求 / 任务 / 决策 / 动态。
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Comment, Topic } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useUpdate, useUsers } from '../lib/hooks.ts';
import { Dialog } from '../components/Dialog.tsx';
import { ActivityFeed, DecisionItem } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { Page } from '../components/Layout.tsx';
import { Popover } from '../components/Picker.tsx';
import { UserPicker } from '../components/pickers.tsx';
import { useQuickCreate } from '../components/QuickCreate.tsx';
import { Button, EmptyState, ErrorState, Input, Loading, PageHeader, Prop, Tabs, Textarea } from '../components/ui.tsx';
import { RequirementsView, TasksView } from './lists.tsx';
import { TeamOverview } from './overview.tsx';

const TABS = ['overview', 'requirements', 'tasks', 'decisions', 'activity'] as const;
type Tab = (typeof TABS)[number];

export function TopicPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['topic', id], queryFn: () => api.get<Topic>(`/api/topics/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <TopicView key={id} topic={q.data} />;
}

function TopicView({ topic }: { topic: Topic }) {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') as Tab | null;
  const tab: Tab = raw && TABS.includes(raw) ? raw : 'overview';
  const quick = useQuickCreate();
  const [editing, setEditing] = useState(false);
  const update = useUpdate('topics', topic.id);
  const ref = { id: topic.id, name: topic.name };

  return (
    <Page wide>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {topic.name}
            {topic.archived && <span className="rounded bg-line-2 px-1.5 py-0.5 text-[12px] font-normal text-ink-3">已归档</span>}
          </span>
        }
        meta={
          <span>
            {topic.owner ? `负责人 ${topic.owner.name}` : '未指定负责人'}
            {' · '}
            {topic.counts.activeRequirements} 个未结束的需求 · {topic.counts.openTasks} 个未完成的任务
            {topic.counts.blocked > 0 && <span className="text-red-600"> · {topic.counts.blocked} 个阻塞</span>}
          </span>
        }
        actions={
          <>
            <Button variant="primary" icon="plus" onClick={() => quick(tab === 'tasks' ? 'task' : 'requirement', { topic: ref })}>
              {tab === 'tasks' ? '新建任务' : '新建需求'}
            </Button>
            <Popover
              width={180}
              align="end"
              buttonTitle="更多"
              buttonClassName="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-white text-ink-2 hover:bg-canvas"
              button={<Icon name="more" size={16} />}
            >
              {(close) => (
                <div className="p-1">
                  <button type="button" className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-line-2" onClick={() => { close(); setEditing(true); }}>
                    <Icon name="edit" size={14} /> 编辑 Topic
                  </button>
                  <button type="button" className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-line-2" onClick={() => { close(); quick('task', { topic: ref }); }}>
                    <Icon name="check" size={14} /> 新建任务
                  </button>
                  <button type="button" className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-line-2" onClick={() => { close(); update.mutate({ archived: !topic.archived }); }}>
                    <Icon name="archive" size={14} /> {topic.archived ? '恢复 Topic' : '归档 Topic'}
                  </button>
                </div>
              )}
            </Popover>
          </>
        }
      >
        {topic.description && <p className="mt-2 max-w-3xl text-sm whitespace-pre-wrap text-ink-2">{topic.description}</p>}
      </PageHeader>
      <div>
        <Tabs
          value={tab}
          onChange={(v) => setParams(v === 'overview' ? {} : { tab: v }, { replace: true })}
          tabs={[
            { value: 'overview', label: '概览' },
            { value: 'requirements', label: '需求', count: topic.counts.activeRequirements },
            { value: 'tasks', label: '任务', count: topic.counts.openTasks },
            { value: 'decisions', label: '决策' },
            { value: 'activity', label: '动态' },
          ]}
        />
      </div>
      {tab === 'overview' && <TeamOverview topicId={topic.id} />}
      {tab === 'requirements' && <RequirementsView topic={ref} />}
      {tab === 'tasks' && <TasksView topic={ref} />}
      {tab === 'decisions' && <TopicDecisions topicId={topic.id} />}
      {tab === 'activity' && <TopicActivity topicId={topic.id} />}
      <EditTopicDialog topic={topic} open={editing} onClose={() => setEditing(false)} />
    </Page>
  );
}

function TopicDecisions({ topicId }: { topicId: string }) {
  const q = useQuery({ queryKey: ['decisions', topicId], queryFn: () => api.get<Comment[]>('/api/decisions', { topicId }) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data?.length)
    return <EmptyState icon="gavel" title="还没有决策" hint="在需求或任务的讨论里，把达成一致的结论标为「决策」，就会汇总到这里。" />;
  return (
    <div className="max-w-3xl rounded-lg border border-line bg-white">
      {q.data.map((c) => (
        <DecisionItem key={c.id} comment={c} />
      ))}
    </div>
  );
}

function TopicActivity({ topicId }: { topicId: string }) {
  const q = useQuery({ queryKey: ['activity', topicId], queryFn: () => api.get<Comment[]>('/api/activity', { topicId, limit: 100 }) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} />;
  return (
    <div className="max-w-3xl">
      <ActivityFeed items={q.data ?? []} empty="这个 Topic 还没有动态" />
    </div>
  );
}

function EditTopicDialog({ topic, open, onClose }: { topic: Topic; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const users = useUsers();
  const [name, setName] = useState(topic.name);
  const [description, setDescription] = useState(topic.description);
  const [chatId, setChatId] = useState(topic.chatId ?? '');
  const [ownerId, setOwnerId] = useState<string | null>(topic.owner?.id ?? null);
  useEffect(() => {
    if (open) {
      setName(topic.name);
      setDescription(topic.description);
      setChatId(topic.chatId ?? '');
      setOwnerId(topic.owner?.id ?? null);
    }
  }, [open, topic]);
  const save = useAction(
    () => api.patch(`/api/topics/${topic.id}`, { name: name.trim(), description, ownerId, chatId: chatId.trim() || null }),
    { success: '已保存' },
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="编辑 Topic"
      width={480}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={!name.trim() || save.isPending}
            onClick={async () => {
              await save.mutateAsync(undefined);
              onClose();
              navigate(`/topics/${topic.id}`, { replace: true });
            }}
          >
            保存
          </Button>
        </>
      }
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="名称" className="h-10 text-[15px]" />
      <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这个方向关注什么" className="mt-2" />
      <div className="mt-2">
        <Prop label="负责人">
          <UserPicker value={users.data?.find((u) => u.id === ownerId) ?? null} onChange={setOwnerId} />
        </Prop>
        <Prop label="飞书群">
          <Input value={chatId} onChange={(e) => setChatId(e.target.value)} placeholder="群 ID（可选），通知会发到这个群" />
        </Prop>
      </div>
    </Dialog>
  );
}
