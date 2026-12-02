// 想法详情：讨论、结论、转需求。
import { AgentHandoff } from '../components/AgentHandoff.tsx';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import type { IdeaDetail, Priority, TopicRef, UserRef } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useTopics, useUpdate, useUsers, type Patch } from '../lib/hooks.ts';
import { fullTime, relativeTime } from '../lib/time.ts';
import { CommentStream } from '../components/Comments.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { NodeLink } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { PriorityPicker, StatusPicker, TagPicker, TopicPicker, TypePicker, UserPicker } from '../components/pickers.tsx';
import { Button, ErrorState, Input, Loading, Prop, Section, Textarea, UserChip } from '../components/ui.tsx';
import { Breadcrumb, DetailLayout, EditableTitle, LinkedNodes, SideBlock, TextBlock } from './detail.tsx';

export function IdeaPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['idea', id], queryFn: () => api.get<IdeaDetail>(`/api/ideas/${id}`) });
  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <IdeaView idea={q.data} />;
}

function IdeaView({ idea }: { idea: IdeaDetail }) {
  const update = useUpdate('ideas', idea.id);
  const save = (patch: Patch) => update.mutate(patch);
  const [converting, setConverting] = useState(false);
  const [concluding, setConcluding] = useState<null | 'concluded' | 'closed'>(null);
  const [conclusion, setConclusion] = useState('');

  const changeStatus = (status: string) => {
    if ((status === 'concluded' || status === 'closed') && !idea.conclusion.trim()) {
      setConclusion('');
      setConcluding(status);
    } else if (status === 'converted') setConverting(true);
    else save({ status });
  };

  const header = (
    <>
      <Breadcrumb items={[{ label: '想法池', to: '/ideas' }, { label: '想法' }]} action={<AgentHandoff type="idea" id={idea.id} title={idea.title} />} />
      <EditableTitle value={idea.title} onSave={(title) => save({ title })} />
      <div className="mt-1 mb-5 text-[13px] text-ink-3">
        {idea.proposer?.name ?? '系统'} 提出于 <span title={fullTime(idea.createdAt)}>{relativeTime(idea.createdAt)}</span>
        {idea.createdVia === 'agent' && <span className="ml-1">· 通过 Agent</span>}
      </div>
    </>
  );

  const main = (
    <>
      <Section title="描述">
        <TextBlock value={idea.description} onSave={(description) => save({ description })} emptyText="说说为什么值得做、想解决什么问题" placeholder="支持 Markdown" />
      </Section>
      <Section title="结论">
        <TextBlock
          value={idea.conclusion}
          onSave={(c) => save({ conclusion: c, ...(idea.status === 'open' || idea.status === 'discussing' ? { status: 'concluded' } : {}) })}
          emptyText="讨论有结论了？写下来"
          placeholder="结论是什么、谁拍板、下一步做什么"
          rows={4}
        />
      </Section>
      {idea.requirements.length > 0 && (
        <Section title="已转为需求" count={idea.requirements.length}>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {idea.requirements.map((r) => (
              <li key={r.id} className="px-3 py-2 text-sm">
                <NodeLink node={r} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <CommentStream type="idea" id={idea.id} />
    </>
  );

  const side = (
    <div className="rounded-lg border border-line bg-white p-4 lg:border-0 lg:bg-transparent lg:p-0">
      <SideBlock>
        <Prop label="状态">
          <StatusPicker type="idea" value={idea.status} onChange={changeStatus} />
        </Prop>
        <Prop label="提出人">
          <div className="pt-1">
            <UserChip user={idea.proposer} />
          </div>
        </Prop>
        <Prop label="标签">
          <TagPicker value={idea.tags} onChange={(tags) => save({ tags })} />
        </Prop>
      </SideBlock>
      <SideBlock>
        <Button variant="primary" icon="sparkle" className="w-full" onClick={() => setConverting(true)}>
          转为需求
        </Button>
        <p className="mt-2 text-[12px] text-ink-3">可以拆成多个需求，分别放进不同 Topic。</p>
      </SideBlock>
      {idea.links.length > 0 && (
        <SideBlock title="关联">
          <LinkedNodes self={{ type: 'idea', id: idea.id }} links={idea.links} />
        </SideBlock>
      )}
    </div>
  );

  return (
    <>
      <DetailLayout header={header} main={main} side={side} />
      <ConvertDialog idea={idea} open={converting} onClose={() => setConverting(false)} />
      <Dialog
        open={!!concluding}
        onClose={() => setConcluding(null)}
        title={concluding === 'closed' ? '关闭想法' : '记录结论'}
        footer={
          <>
            <Button onClick={() => setConcluding(null)}>取消</Button>
            <Button
              variant="primary"
              disabled={!conclusion.trim()}
              onClick={() => {
                save({ status: concluding, conclusion: conclusion.trim() });
                setConcluding(null);
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <p className="mb-2 text-[13px] text-ink-3">{concluding === 'closed' ? '为什么不做了？' : '讨论的结论是什么？'}</p>
        <Textarea autoFocus rows={4} value={conclusion} onChange={(e) => setConclusion(e.target.value)} />
      </Dialog>
    </>
  );
}

interface Draft {
  title: string;
  type: string;
  priority: Priority;
  topic: TopicRef | null;
  owner: UserRef | null;
}

function ConvertDialog({ idea, open, onClose }: { idea: IdeaDetail; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const topics = useTopics();
  const users = useUsers();
  const blank = (title = ''): Draft => ({ title, type: 'product', priority: 'P2', topic: null, owner: null });
  const [drafts, setDrafts] = useState<Draft[]>([blank(idea.title)]);
  const convert = useAction(
    () =>
      api.post<IdeaDetail>(`/api/ideas/${idea.id}/convert`, {
        requirements: drafts
          .filter((d) => d.title.trim())
          .map((d) => ({ title: d.title.trim(), type: d.type, priority: d.priority, topicId: d.topic?.id ?? null, ownerId: d.owner?.id ?? null })),
      }),
    { success: '已转为需求' },
  );
  const set = (i: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const submit = async () => {
    const before = new Set(idea.requirements.map((r) => r.id));
    const res = await convert.mutateAsync(undefined);
    onClose();
    const created = res.requirements.filter((r) => !before.has(r.id));
    if (created.length === 1) navigate(`/requirements/${created[0]!.id}`);
  };
  const valid = drafts.some((d) => d.title.trim());

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="转为需求"
      width={640}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!valid || convert.isPending} onClick={() => void submit()}>
            创建 {drafts.filter((d) => d.title.trim()).length} 个需求
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {drafts.map((d, i) => (
          <div key={i} className="rounded-lg border border-line p-3">
            <div className="flex items-center gap-2">
              <Input autoFocus={i === 0} value={d.title} onChange={(e) => set(i, { title: e.target.value })} placeholder="需求标题" />
              {drafts.length > 1 && (
                <button type="button" aria-label="移除" title="移除" onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))} className="rounded p-1.5 text-ink-3 hover:bg-line-2">
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <div className="mt-2 grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              <Prop label="Topic">
                <TopicPicker value={d.topic} onChange={(id) => set(i, { topic: topics.data?.find((t) => t.id === id) ?? null })} />
              </Prop>
              <Prop label="负责人">
                <UserPicker value={d.owner} onChange={(id) => set(i, { owner: users.data?.find((u) => u.id === id) ?? null })} />
              </Prop>
              <Prop label="类型">
                <TypePicker kind="requirement" value={d.type} onChange={(type) => set(i, { type })} />
              </Prop>
              <Prop label="优先级">
                <PriorityPicker value={d.priority} onChange={(priority) => set(i, { priority })} />
              </Prop>
            </div>
          </div>
        ))}
      </div>
      <Button size="sm" variant="ghost" icon="plus" className="mt-2" onClick={() => setDrafts((ds) => [...ds, blank()])}>
        再拆一个
      </Button>
    </Dialog>
  );
}
