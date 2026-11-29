// 全部决策 + 搜索 + 404。
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type { Comment, SearchResult } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useTopics } from '../lib/hooks.ts';
import { DecisionItem } from '../components/feed.tsx';
import { Icon } from '../components/Icon.tsx';
import { Page } from '../components/Layout.tsx';
import { filterButton, Picker } from '../components/Picker.tsx';
import { IdeaList, RequirementList, TaskList } from '../components/rows.tsx';
import { Checkbox, cx, EmptyState, ErrorState, Input, Loading, PageHeader, Section } from '../components/ui.tsx';

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function DecisionsPage() {
  const [params, setParams] = useSearchParams();
  const topicId = params.get('topicId') ?? '';
  const [query, setQuery] = useState('');
  const [superseded, setSuperseded] = useState(false);
  const q = useDebounced(query.trim());
  const topics = useTopics();
  const topic = topics.data?.find((t) => t.id === topicId);
  const list = useQuery({
    queryKey: ['decisions', 'all', topicId, q, superseded],
    queryFn: () =>
      api.get<Comment[]>('/api/decisions', { topicId: topicId || undefined, query: q || undefined, includeSuperseded: superseded || undefined, limit: 200 }),
  });

  return (
    <Page>
      <PageHeader title="全部决策" meta="讨论中标记为决策的结论，按时间倒序。" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Icon name="search" size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索决策内容" className="pl-8" />
        </div>
        <Picker
          button={
            <>
              <span className={cx(topic && 'text-accent-700')}>{topic?.name ?? '全部 Topic'}</span>
              <Icon name="chevronDown" size={12} className="text-ink-3" />
            </>
          }
          buttonClassName={cx(filterButton, topic && 'border-accent-200 bg-accent-50')}
          options={(topics.data ?? []).map((t) => ({ value: t.id, label: t.name }))}
          selected={topicId ? [topicId] : []}
          onPick={(id) => setParams({ topicId: id }, { replace: true })}
          clearLabel={topicId ? '全部 Topic' : undefined}
          onClear={() => setParams({}, { replace: true })}
        />
        <Checkbox checked={superseded} onChange={setSuperseded} label="含已被推翻的" />
      </div>
      {list.isLoading ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data?.length ? (
        <EmptyState icon="gavel" title={q ? '没有匹配的决策' : '还没有决策'} hint={q ? undefined : '在讨论里把达成一致的结论标为「决策」，就会汇总到这里。'} />
      ) : (
        <div className="rounded-lg border border-line bg-white">
          {list.data.map((c) => (
            <DecisionItem key={c.id} comment={c} />
          ))}
        </div>
      )}
    </Page>
  );
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const initial = params.get('q') ?? '';
  const [query, setQuery] = useState(initial);
  useEffect(() => setQuery(initial), [initial]);
  const q = useDebounced(query.trim());
  useEffect(() => {
    if (q !== initial) setParams(q ? { q } : {}, { replace: true });
  }, [q, initial, setParams]);
  const res = useQuery({
    queryKey: ['search', q],
    enabled: !!q,
    queryFn: () => api.get<SearchResult>('/api/search', { query: q }),
  });
  const d = res.data;
  const total = d ? d.topics.length + d.ideas.length + d.requirements.length + d.tasks.length : 0;

  return (
    <Page>
      <div className="relative mb-6">
        <Icon name="search" size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
        <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索想法、需求、任务、Topic" className="h-10 pl-9 text-[15px]" />
      </div>
      {!q ? (
        <EmptyState icon="search" title="输入关键词开始搜索" hint="会匹配标题和描述。" />
      ) : res.isLoading ? (
        <Loading />
      ) : res.isError ? (
        <ErrorState error={res.error} />
      ) : !d || total === 0 ? (
        <EmptyState icon="search" title={`没有找到「${q}」`} />
      ) : (
        <>
          {d.topics.length > 0 && (
            <Section title="Topic" count={d.topics.length}>
              <div className="rounded-lg border border-line bg-white">
                {d.topics.map((t) => (
                  <Link key={t.id} to={`/topics/${t.id}`} className="flex items-center gap-2 border-b border-line px-3 py-2.5 text-sm last:border-b-0 hover:bg-canvas">
                    <Icon name="hash" size={14} className="text-ink-3" />
                    {t.name}
                    <span className="ml-auto text-[12px] text-ink-3">{t.counts.activeRequirements} 个未结束的需求</span>
                  </Link>
                ))}
              </div>
            </Section>
          )}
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
    </Page>
  );
}

export function NotFoundPage() {
  return (
    <Page>
      <EmptyState
        icon="search"
        title="页面不存在"
        hint="链接可能已失效。"
        action={
          <Link to="/mine" className="text-sm text-accent-600 hover:underline">
            回到和我相关
          </Link>
        }
      />
    </Page>
  );
}
