// 搜索 + 404。
import { useLayoutEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { SearchResult } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { Icon } from '../components/Icon.tsx';
import { FoldList } from '../components/FoldList.tsx';
import { FOLD_PAGE } from '../components/fold-logic.ts';
import { IdeaList, RequirementList, TaskList } from '../components/rows.tsx';
import { EmptyState, ErrorState, Input, Loading, Section } from '../components/ui.tsx';

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const urlQuery = params.get('q') ?? '';
  const q = urlQuery.trim();
  const [draft, setDraft] = useState<{ entry: string; value: string } | null>(null);
  const query = draft?.entry === location.key ? draft.value : urlQuery;
  useLayoutEffect(() => {
    if (!draft) return;
    if (draft.entry !== location.key) {
      setDraft(null);
      return;
    }
    const value = draft.value.trim();
    if (value === urlQuery) return;
    const href = window.location.href;
    const timer = window.setTimeout(() => {
      if (window.location.href !== href) return;
      const next = new URLSearchParams(params);
      if (value) next.set('q', value);
      else next.delete('q');
      setParams(next, { replace: true });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [draft, location.key, params, setParams, urlQuery]);
  const res = useQuery({
    queryKey: ['search', q],
    enabled: !!q,
    queryFn: async () => {
      const all: SearchResult = { topics: [], ideas: [], requirements: [], tasks: [] };
      for (let offset = 0; ; offset += 200) {
        const page = await api.get<SearchResult>('/api/search', { query: q, limit: 200, offset });
        const keys = ['topics', 'ideas', 'requirements', 'tasks'] as const;
        if (offset && keys.some(k => page[k].length && all[k].some(item => item.id === page[k][0]?.id))) return { items: all, truncated: true };
        all.topics.push(...page.topics); all.ideas.push(...page.ideas); all.requirements.push(...page.requirements); all.tasks.push(...page.tasks);
        if (keys.every(k => page[k].length < 200)) return { items: all, truncated: false };
      }
    },
  });
  const d = res.data?.items;
  const total = d ? d.topics.length + d.ideas.length + d.requirements.length + d.tasks.length : 0;

  return (
    <>
      <div className="relative mb-6">
        <Icon name="search" size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
        <Input autoFocus value={query} onChange={(e) => setDraft({ entry: location.key, value: e.target.value })} placeholder="搜索想法、需求、任务、Topic" className="h-10 pl-9 text-[15px]" />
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
          {res.data?.truncated && <p className="mb-3 text-sm text-amber-700">搜索结果尚未全部加载，请联系管理员更新服务。</p>}
          {d.topics.length > 0 && (
            <Section title="Topic" count={d.topics.length}>
              <div className="rounded-lg border border-line bg-white">
                <FoldList items={d.topics} pageSize={FOLD_PAGE} render={(t) => (
                  <Link key={t.id} to={`/topics/${t.id}`} className="flex items-center gap-2 border-b border-line px-3 py-2.5 text-sm last:border-b-0 hover:bg-canvas">
                    <Icon name="hash" size={14} className="text-ink-3" />
                    {t.name}
                  </Link>
                )} />
              </div>
            </Section>
          )}
          {d.requirements.length > 0 && (
            <Section title="需求" count={d.requirements.length}>
              <RequirementList storageName="search-requirements" items={d.requirements} filtered paginate />
            </Section>
          )}
          {d.tasks.length > 0 && (
            <Section title="任务" count={d.tasks.length}>
              <TaskList storageName="search-tasks" items={d.tasks} filtered paginate />
            </Section>
          )}
          {d.ideas.length > 0 && (
            <Section title="想法" count={d.ideas.length}>
              <IdeaList items={d.ideas} />
            </Section>
          )}
        </>
      )}
    </>
  );
}

export function NotFoundPage() {
  return (
    <>
      <EmptyState
        icon="search"
        title="页面不存在"
        hint="链接可能已失效。"
        action={
          <Link to="/mine" className="text-sm text-primary-600 hover:underline">
            回到和我相关
          </Link>
        }
      />
    </>
  );
}
