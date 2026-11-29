import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './style.css';
import type { Row } from './components/shared';
import { labels, api, useData, Quick } from './components/shared';
import { Avatar } from './components/Avatar';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Topics } from './pages/Topics';
import { Pool } from './pages/Pool';
import { Ideas } from './pages/Ideas';
import { Detail } from './pages/Detail';
import { Decisions } from './pages/Decisions';
import { Tags } from './pages/Tags';
import { My } from './pages/My';
export { Pool } from './pages/Pool';
export { CommentStream } from './components/shared';

function App() {
  const me = useData('/auth/status');
  const location = useLocation();
  const section =
    (
      {
        '/': '首页看板',
        '/topics': 'Topic',
        '/pool': '需求池',
        '/ideas': '想法池',
        '/decisions': '决策记录',
        '/tags': '标签',
        '/my': '我的',
      } as Record<string, string>
    )[location.pathname] ||
    labels[location.pathname.split('/')[1]] ||
    '工作空间';
  const [globalTags, setGlobalTags] = useState<string[]>([]);
  const [quick, setQuick] = useState('');
  const [quickTopic, setQuickTopic] = useState('');
  const [quickOwner, setQuickOwner] = useState('');
  const quickTopics = useData('/api/topic', !!me.data);
  const quickUsers = useData('/api/users', !!me.data);
  const [menuOpen, setMenuOpen] = useState(false);
  const [search, setSearch] = useState('');
  const results = useData(`/api/search?q=${encodeURIComponent(search)}`, search.trim().length > 0);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setQuick('');
        setMenuOpen(false);
        setSearch('');
      }
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement
      )
        return;
      if (event.key.toLowerCase() === 'c') {
        event.preventDefault();
        setQuick('requirement');
      }
      if (event.key === '/') {
        event.preventDefault();
        document.getElementById('global-search')?.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const tags = useData('/api/tags', !!me.data);
  if (me.isLoading) return <div className="loading">正在进入工作空间…</div>;
  if (!me.data) return <Login />;
  return (
    <div className="layout">
      {menuOpen && <button className="nav-backdrop" aria-label="关闭导航" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <Link className="logo" to="/">
          <span className="brand-mark small">V</span>
          <span>
            VSpace<small>团队协作空间</small>
          </span>
        </Link>
        <div className="nav-caption">工作空间</div>
        <nav>
          {[
            ['/', '首页看板'],
            ['/topics', 'Topic'],
            ['/pool', '需求池'],
            ['/ideas', '想法池'],
            ['/decisions', '决策记录'],
            ['/tags', '标签'],
            ['/my', '我的'],
          ].map(([to, name]) => (
            <Link key={to} to={to} onClick={() => setMenuOpen(false)}>
              {name}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <Avatar name={String(me.data.name)} />
          <div>
            <b>{me.data.name}</b>
            <small>团队成员</small>
          </div>
          <button
            className="text"
            onClick={async () => {
              await api('/auth/logout', 'POST');
              window.location.reload();
            }}
          >
            退出
          </button>
        </div>
      </aside>
      <main>
        <div className="topbar">
          <button
            className="menu-toggle secondary"
            aria-label="打开导航"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            ☰
          </button>
          <span>{section}</span>
          <div className="top-actions">
            <div className="search-box">
              <input
                id="global-search"
                aria-label="全局搜索"
                placeholder="搜索事项"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <div className="search-results">
                  {Array.isArray(results.data) && results.data.length ? (
                    Object.entries(labels).map(([kind, label]) => {
                      const matches = (results.data as Row[]).filter((item) => item.kind === kind);
                      return matches.length ? <div key={kind}><b className="search-group">{label}</b>{matches.map((item) => (
                        <Link key={item.id} to={`/${item.kind}/${item.id}`} onClick={() => setSearch('')}>{item.title}</Link>
                      ))}</div> : null;
                    })
                  ) : (
                    <span>没有找到匹配事项</span>
                  )}
                </div>
              )}
            </div>
            <select
              aria-label="按标签筛选"
              value=""
              onChange={(e) => {
                if (e.target.value && !globalTags.includes(e.target.value))
                  setGlobalTags([...globalTags, e.target.value]);
              }}
            >
              <option value="">＋ 按标签筛选</option>
              {((tags.data as Row[]) || [])
                .filter((t) => !t.archived)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
            <button onClick={() => setQuick(quick ? '' : 'requirement')}>＋ 快速新建</button>
          </div>
        </div>
        {globalTags.length > 0 && (
          <div className="global-tags">
            筛选标签：
            {globalTags.map((id) => (
              <button
                key={id}
                className="chip"
                onClick={() => setGlobalTags(globalTags.filter((x) => x !== id))}
              >
                {((tags.data as Row[]) || []).find((t) => t.id === id)?.name} ×
              </button>
            ))}
            <button className="text" onClick={() => setGlobalTags([])}>
              清除
            </button>
          </div>
        )}
        {quick && (
          <div className="quick-modal">
            <div className="tabs">
              {['idea', 'requirement', 'task', 'bug', 'topic'].map((k) => (
                <button className={quick === k ? 'active' : ''} key={k} onClick={() => setQuick(k)}>
                  {k === 'bug' ? 'Bug' : labels[k]}
                </button>
              ))}
              <button onClick={() => setQuick('')}>关闭</button>
            </div>
            <div className="inline">
              <label>
                Topic{' '}
                <select
                  value={quickTopic}
                  onChange={(event) => setQuickTopic(event.target.value)}
                  disabled={quick === 'topic'}
                >
                  <option value="">无 Topic</option>
                  {((quickTopics.data as Row[]) || []).map((topic) => (
                    <option value={topic.id} key={topic.id}>
                      {topic.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                负责人{' '}
                <select value={quickOwner} onChange={(event) => setQuickOwner(event.target.value)}>
                  <option value="">未指定</option>
                  {((quickUsers.data as Row[]) || []).map((user) => (
                    <option value={user.id} key={user.id}>
                      {user.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <Quick
              kind={quick === 'bug' ? 'requirement' : quick}
              extra={{
                ...(quickTopic && quick !== 'topic' ? { topicId: quickTopic } : {}),
                ...(quickOwner
                  ? { [quick === 'task' ? 'assigneeId' : 'ownerId']: quickOwner }
                  : {}),
                ...(quick === 'bug' ? { type: 'Bug' } : {}),
              }}
              onDone={() => {
                setQuick('');
                setQuickTopic('');
                setQuickOwner('');
              }}
            />
          </div>
        )}
        <div className="content">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/topics" element={<Topics />} />
            <Route path="/pool" element={<Pool globalTags={globalTags} />} />
            <Route path="/ideas" element={<Ideas globalTags={globalTags} />} />
            <Route path="/:kind/:id" element={<Detail />} />
            <Route path="/decisions" element={<Decisions />} />
            <Route path="/tags" element={<Tags />} />
            <Route path="/my" element={<My />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 10000, refetchOnWindowFocus: false } },
});
if (document.getElementById('root'))
  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>,
  );
