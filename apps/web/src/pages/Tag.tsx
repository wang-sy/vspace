// 标签页：带这个标签的想法、需求、任务；在这里改名、换颜色、合并、归档。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import type { Tag, TagEventView, TaggedItems } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useTags } from '../lib/hooks.ts';
import { relativeTime } from '../lib/time.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { Page } from '../components/Layout.tsx';
import { Picker, Popover } from '../components/Picker.tsx';
import { IdeaList, RequirementList, TaskList } from '../components/rows.tsx';
import { Button, Checkbox, cx, EmptyState, ErrorState, Input, Loading, PageHeader, Section } from '../components/ui.tsx';

const COLORS = [null, '#574cde', '#2f80c2', '#7c5cc4', '#e07b39', '#d64545', '#c99a06', '#6b7280'] as const;
const dot = (color: string | null) => ({ background: color ?? '#9aa3ad' });

function describeTagEvent(e: TagEventView): string {
  const who = e.actor?.name ?? '系统';
  switch (e.kind) {
    case 'created':
      return `${who} 创建了标签`;
    case 'renamed':
      return `${who} 把名称从「${e.data.from}」改为「${e.data.to}」`;
    case 'merged':
      return e.data.into ? `${who} 把它合并到了「${e.data.into}」` : `${who} 把「${e.data.from}」合并了进来`;
    case 'archived':
      return `${who} 归档了标签`;
    case 'restored':
      return `${who} 恢复了标签`;
    default:
      return `${who} 修改了标签`;
  }
}

export function TagPage() {
  const { id = '' } = useParams();
  const [closed, setClosed] = useState(false);
  const items = useQuery({
    queryKey: ['tag-items', id, closed],
    queryFn: () => api.get<TaggedItems>(`/api/tags/${id}/items`, { includeClosed: closed }),
  });
  const history = useQuery({ queryKey: ['tag-history', id], queryFn: () => api.get<TagEventView[]>(`/api/tags/${id}/history`) });
  if (items.isLoading) return <Loading />;
  if (items.isError || !items.data) return <ErrorState error={items.error} onRetry={() => void items.refetch()} />;
  const tag = items.data.tags[0];
  if (!tag) return <EmptyState icon="tag" title="标签不存在" />;
  const d = items.data;
  const total = d.ideas.length + d.requirements.length + d.tasks.length;

  return (
    <Page>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full" style={dot(tag.color)} />
            {tag.name}
            {tag.archived && <span className="rounded bg-line-2 px-1.5 py-0.5 text-[12px] font-normal text-ink-3">已归档</span>}
          </span>
        }
        meta={tag.mergedInto ? `已合并到「${tag.mergedInto.name}」` : tag.description || `${tag.usage} 处在用`}
        actions={<TagActions tag={tag} />}
      />
      <div className="mb-4">
        <Checkbox checked={closed} onChange={setClosed} label="含已结束" />
      </div>
      {total === 0 ? (
        <EmptyState icon="tag" title="没有内容带这个标签" hint={closed ? undefined : '已结束的内容默认不显示。'} />
      ) : (
        <>
          {d.requirements.length > 0 && (
            <Section title="需求" count={d.requirements.length}>
              <RequirementList items={d.requirements} />
            </Section>
          )}
          {d.tasks.length > 0 && (
            <Section title="任务" count={d.tasks.length}>
              <TaskList items={d.tasks} />
            </Section>
          )}
          {d.ideas.length > 0 && (
            <Section title="想法" count={d.ideas.length}>
              <IdeaList items={d.ideas} />
            </Section>
          )}
        </>
      )}
      {!!history.data?.length && (
        <Section title="标签记录">
          <ul className="space-y-1.5 text-[13px] text-ink-2">
            {history.data.map((e, i) => (
              <li key={i} className="flex gap-2">
                <span className="min-w-0 flex-1">{describeTagEvent(e)}</span>
                <span className="shrink-0 text-ink-3">{relativeTime(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </Page>
  );
}

function TagActions({ tag }: { tag: Tag }) {
  const navigate = useNavigate();
  const tags = useTags();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(tag.name);
  const update = useAction((patch: Record<string, unknown>) => api.patch(`/api/tags/${tag.id}`, patch));
  const merge = useAction((targetId: string) => api.post('/api/tags/merge', { sourceId: tag.id, targetId }), { success: '已合并' });
  const others = (tags.data ?? []).filter((t) => t.id !== tag.id && !t.archived);

  return (
    <>
      <Popover
        width={200}
        align="end"
        buttonClassName="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-white px-2.5 text-sm hover:bg-canvas"
        button={
          <>
            <span className="h-2.5 w-2.5 rounded-full" style={dot(tag.color)} />
            颜色
          </>
        }
      >
        {(close) => (
          <div className="flex flex-wrap gap-2 p-3">
            {COLORS.map((c) => (
              <button
                key={c ?? 'none'}
                type="button"
                aria-label={c ?? '无颜色'}
                title={c ?? '无颜色'}
                onClick={() => {
                  update.mutate({ color: c });
                  close();
                }}
                style={c ? dot(c) : { background: '#fff' }}
                className={cx('h-6 w-6 rounded-full border-2', tag.color === c ? 'border-ink' : 'border-white ring-1 ring-line')}
              />
            ))}
          </div>
        )}
      </Popover>
      <Button
        icon="edit"
        onClick={() => {
          setName(tag.name);
          setRenaming(true);
        }}
      >
        改名
      </Button>
      <Picker
        align="end"
        width={240}
        buttonClassName="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-white px-3 text-sm hover:bg-canvas"
        button={
          <>
            <Icon name="merge" size={16} /> 合并到…
          </>
        }
        searchable
        placeholder="选择保留的标签"
        options={others.map((t) => ({ value: t.id, label: t.name, hint: `${t.usage}` }))}
        selected={[]}
        onPick={async (targetId) => {
          await merge.mutateAsync(targetId);
          navigate(`/tags/${targetId}`, { replace: true });
        }}
      />
      <Button icon="archive" onClick={() => update.mutate({ archived: !tag.archived })}>
        {tag.archived ? '恢复' : '归档'}
      </Button>
      <Dialog
        open={renaming}
        onClose={() => setRenaming(false)}
        title="重命名标签"
        width={400}
        footer={
          <>
            <Button onClick={() => setRenaming(false)}>取消</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              onClick={() => {
                if (name.trim() !== tag.name) update.mutate({ name: name.trim() });
                setRenaming(false);
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        <p className="mt-2 text-[12px] text-ink-3">所有带这个标签的内容会一起更新。</p>
      </Dialog>
    </>
  );
}
