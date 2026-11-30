// 应用外框：左侧导航（想法池、和我相关、各 Topic、未归类），手机上收进抽屉。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { MyItems, UserRef } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useMe, useTopics, useUsers } from '../lib/hooks.ts';
import { Dialog } from './Dialog.tsx';
import { useMainScroll } from './useMainScroll.ts';
import { Icon, type IconName } from './Icon.tsx';
import { Popover } from './Picker.tsx';
import { UserPicker } from './pickers.tsx';
import { QuickCreateProvider, useQuickCreate } from './QuickCreate.tsx';
import { Avatar, Button, cx, Input, Loading, Prop, Textarea } from './ui.tsx';

export function useMyItems() {
  return useQuery({ queryKey: ['me', 'items'], queryFn: () => api.get<MyItems>('/api/me/items') });
}

function NavItem({
  to,
  icon,
  label,
  end,
  muted,
}: {
  to: string;
  icon: IconName;
  label: string;
  end?: boolean;
  muted?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          'flex h-10 items-center gap-2 rounded-control px-3 text-sm',
          isActive ? 'bg-primary-50 font-medium text-primary-900' : muted ? 'text-ink-3 hover:bg-line-2' : 'text-ink-2 hover:bg-line-2',
        )
      }
    >
      <Icon name={icon} size={16} className="shrink-0 opacity-80" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </NavLink>
  );
}

function Sidebar({ onNewTopic }: { onNewTopic: () => void }) {
  const me = useMe();
  const topics = useTopics();
  const quick = useQuickCreate();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const logout = useAction(() => api.post('/auth/logout'));

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="flex items-center gap-3 px-4 pt-5 pb-4">
        <img src="/favicon.svg" alt="" className="h-8 w-8" />
        <span className="text-base font-semibold">VSpace</span>
      </div>
      <div className="space-y-2 px-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
          }}
          className="relative"
        >
          <Icon name="search" size={14} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索" className="h-9 bg-white pl-8" />
        </form>
        <Button variant="primary" icon="plus" className="w-full" onClick={() => quick('idea')}>
          新建
        </Button>
      </div>
      <nav className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <div className="space-y-0.5">
          <NavItem to="/ideas" icon="idea" label="想法池" />
          <NavItem to="/board" icon="board" label="看板" />
          <NavItem to="/gantt" icon="calendar" label="甘特图" />
          <NavItem to="/mine" icon="me" label="和我相关" />
        </div>
        <div className="mt-5 mb-1 flex items-center px-2">
          <span className="flex-1 text-[12px] font-medium text-ink-3">Topic</span>
          <button
            type="button"
            title="新建 Topic"
            aria-label="新建 Topic"
            onClick={onNewTopic}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:bg-line-2 hover:text-ink"
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div className="space-y-0.5">
          {topics.data?.map((t) => (
            <NavItem key={t.id} to={`/topics/${t.id}`} icon="hash" label={t.name} />
          ))}
          {topics.data?.length === 0 && (
            <button type="button" onClick={onNewTopic} className="w-full px-2 py-1.5 text-left text-[13px] text-ink-3 hover:text-primary-600">
              按方向建一个 Topic，把需求归进去
            </button>
          )}
          <NavItem to="/unclassified" icon="inbox" label="未归类" muted />
        </div>
      </nav>
      <div className="border-t border-line px-3 py-2">
        <Popover
          width={200}
          mobileSheet={false}
          buttonTitle="账户菜单"
          buttonClassName="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-line-2"
          button={
            <>
              <Avatar user={me.data ?? null} size={22} />
              <span className="min-w-0 flex-1 truncate text-left">{me.data?.name}</span>
              <Icon name="settings" size={14} className="text-ink-3" />
            </>
          }
        >
          {(close) => (
            <div className="p-1">
              <Link to="/settings" onClick={close} className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm hover:bg-line-2">
                <Icon name="settings" size={14} /> 设置与 Agent 接入
              </Link>
              <button
                type="button"
                onClick={async () => {
                  await logout.mutateAsync(undefined);
                  window.location.assign('/login');
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-line-2"
              >
                <Icon name="logout" size={14} /> 退出登录
              </button>
            </div>
          )}
        </Popover>
      </div>
    </div>
  );
}

function NewTopicDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [owner, setOwner] = useState<UserRef | null>(null);
  const me = useMe();
  const users = useUsers();
  const create = useAction(() =>
    api.post<{ id: string }>('/api/topics', { name: name.trim(), description, ownerId: owner?.id ?? me.data?.id ?? null }),
  );
  const submit = async () => {
    if (!name.trim()) return;
    const topic = await create.mutateAsync(undefined);
    setName('');
    setDescription('');
    onClose();
    navigate(`/topics/${topic.id}`);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="新建 Topic"
      width={480}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={!name.trim() || create.isPending} onClick={() => void submit()}>
            创建
          </Button>
        </>
      }
    >
      <div className="mb-2 text-[13px] text-ink-3">Topic 是一个长期的业务方向，例如「增长」「支付」。</div>
      <Input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void submit()}
        placeholder="名称"
        className="h-10 text-[15px]"
      />
      <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="这个方向关注什么（可选）" className="mt-2" />
      <div className="mt-2">
        <Prop label="负责人">
          <UserPicker value={owner ?? me.data ?? null} onChange={(id) => setOwner(users.data?.find((u) => u.id === id) ?? null)} />
        </Prop>
      </div>
    </Dialog>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const [newTopic, setNewTopic] = useState(false);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const mainScroll = useMainScroll();
  const location = useLocation();
  const quick = useQuickCreate();
  useEffect(() => setDrawer(false), [location.key]);
  useEffect(() => {
    if (!drawer) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      setDrawer(false);
      drawerTrigger.current?.focus();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [drawer]);

  return (
    <div className="flex h-full">
      <aside className="hidden w-60 shrink-0 border-r border-line md:block">
        <Sidebar onNewTopic={() => setNewTopic(true)} />
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-30 md:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setDrawer(false)} />
          <aside id="mobile-navigation" className="absolute inset-y-0 left-0 w-[82%] max-w-72 shadow-xl">
            <Sidebar onNewTopic={() => setNewTopic(true)} />
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:hidden">
          <button ref={drawerTrigger} type="button" aria-label="打开导航" title="打开导航" aria-expanded={drawer} aria-controls={drawer ? 'mobile-navigation' : undefined} onClick={() => setDrawer(true)} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-2 hover:bg-line-2">
            <Icon name="menu" size={20} />
          </button>
          <Link to="/mine" className="flex items-center gap-1.5 text-[15px] font-semibold">
            <img src="/favicon.svg" alt="" className="h-5 w-5" />
            VSpace
          </Link>
          <div className="ml-auto flex items-center">
            <Link to="/search" aria-label="搜索" title="搜索" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-2 hover:bg-line-2">
              <Icon name="search" size={18} />
            </Link>
            <button type="button" aria-label="新建" title="新建" onClick={() => quick('idea')} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-primary-600 hover:bg-line-2">
              <Icon name="plus" size={20} />
            </button>
          </div>
        </header>
        <main ref={mainScroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="w-full min-w-0 px-3 py-5 sm:px-4 sm:py-7">{children}</div>
        </main>
      </div>
      <NewTopicDialog open={newTopic} onClose={() => setNewTopic(false)} />
    </div>
  );
}

export function AppLayout() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  if (!me.data) return <Loading label="正在跳转到登录…" />;
  return (
    <QuickCreateProvider>
      <Shell>
        <Outlet />
      </Shell>
    </QuickCreateProvider>
  );
}
