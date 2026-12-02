// 登录与授权相关的独立页面：不显示侧栏，居中卡片。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError, errorMessage } from '../lib/api.ts';
import { authErrors } from '../lib/auth-errors.ts';
import { Button, Input } from '../components/ui.tsx';

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm rounded-dialog border border-line bg-white p-8 shadow-card">
        <div className="mb-5 flex items-center gap-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="text-base font-semibold">VSpace</span>
        </div>
        <h1 className="mb-4 text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const [params] = useSearchParams();
  const verified = params.get('kntech') === 'verified';
  const [safeNext] = useState(() => {
    let next = params.get('next');
    try { if (verified) next = sessionStorage.getItem('vspace.kntech.next') || next; } catch { /* Storage may be disabled. */ }
    return next?.startsWith('/') && !next.startsWith('//') && !/[\\\t\r\n]/.test(next) ? next : '/mine';
  });
  const options = useQuery({
    queryKey: ['auth-options'],
    queryFn: () => api.get<{ feishu: boolean; devLogin: boolean; kntech: boolean }>('/api/auth/options'),
  });
  const [username, setUsername] = useState('');
  const [error, setError] = useState(params.get('error') ? (authErrors[params.get('error')!] ?? '登录失败，请重试。') : '');
  const [busy, setBusy] = useState(false);
  const returned = useRef(false);
  useEffect(() => {
    if (!verified || !options.data?.kntech || returned.current) return;
    returned.current = true;
    try { sessionStorage.removeItem('vspace.kntech.next'); } catch { /* Optional storage. */ }
    window.history.replaceState(window.history.state, '', '/login?' + new URLSearchParams({ next: safeNext }));
    setBusy(true);
    api.post('/auth/kntech').then(() => window.location.replace(safeNext)).catch(e => {
      setError(errorMessage(e));
      setBusy(false);
    });
  }, [verified, options.data?.kntech, safeNext]);

  const login = async (method: 'dev' | 'kntech') => {
    if (method === 'dev' && !username.trim()) return;
    setBusy(true);
    try {
      if (method === 'kntech') await api.post('/auth/kntech');
      else await api.post('/auth/dev-login', { username: username.trim() });
      window.location.assign(safeNext);
    } catch (e) {
      if (method === 'kntech' && e instanceof ApiError && e.status === 401 && e.code === 'kntech_login') {
        try { sessionStorage.setItem('vspace.kntech.next', safeNext); } catch { /* Return to the workspace home if unavailable. */ }
        window.location.assign('/auth/kntech');
        return;
      }
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <AuthCard title="登录">
      <p className="mb-5 text-sm text-ink-2">团队的想法、需求和任务都在这里。</p>
      {error && <div className="mb-4 rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
      {(!options.data?.kntech || options.data.feishu) && (
        <form method="post" action={`/auth/feishu/login?next=${encodeURIComponent(safeNext)}`}>
          <Button type="submit" variant="primary" className="h-11 w-full" disabled={!options.data?.feishu || busy}>
            {options.data?.kntech ? '使用 VSpace 飞书账号登录' : '使用飞书登录'}
          </Button>
        </form>
      )}
      {options.data?.kntech && (
        <>
          {options.data.feishu && (
            <p className="mb-2 mt-4 text-[13px] text-ink-2">尚未开通 VSpace 飞书登录？过渡期间可继续使用原企业账号。</p>
          )}
          <Button variant={options.data.feishu ? 'secondary' : 'primary'} className="h-11 w-full" disabled={busy} onClick={() => void login('kntech')}>
            {options.data.feishu ? '使用原企业账号登录' : '使用企业账号登录'}
          </Button>
        </>
      )}
      {options.data && !options.data.feishu && !options.data.kntech && (
        <p className="mt-2 text-[12px] text-ink-3">飞书登录未配置，请联系管理员。</p>
      )}
      {options.data?.feishu && params.get('error') === 'identity_unlinked' && (
        <form method="post" action={`/auth/feishu/join?next=${encodeURIComponent(safeNext)}`} className="mt-3">
          <Button type="submit" className="w-full">我是新成员，创建 VSpace 账号</Button>
        </form>
      )}
      {options.data?.devLogin && (
        <div className="mt-6 border-t border-line pt-5">
          <div className="mb-2 text-[13px] text-ink-3">本地开发登录</div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void login('dev');
            }}
          >
            <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="用户名，例如 alice" aria-label="用户名" />
            <Button type="submit" disabled={busy || !username.trim()}>
              登录
            </Button>
          </form>
        </div>
      )}
    </AuthCard>
  );
}

function useAuthed() {
  return useQuery({ queryKey: ['me'], queryFn: () => api.get<{ id: string; name: string }>('/api/me') });
}

export function DevicePage() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('code') ?? '');
  const [submitted, setSubmitted] = useState(params.get('code') ?? '');
  const me = useAuthed();
  const info = useQuery({
    queryKey: ['device', submitted],
    enabled: !!submitted && !!me.data,
    queryFn: () => api.get<{ userCode: string; clientName: string; expiresAt: string }>(`/api/device/${encodeURIComponent(submitted)}`),
  });
  const [done, setDone] = useState<'approved' | 'denied' | null>(null);
  const [error, setError] = useState('');

  const decide = async (decision: 'approve' | 'deny') => {
    try {
      await api.post(`/api/device/${encodeURIComponent(submitted)}/${decision}`);
      setDone(decision === 'approve' ? 'approved' : 'denied');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (done) {
    return (
      <AuthCard title={done === 'approved' ? '已授权' : '已拒绝'}>
        <p className="text-sm text-ink-2">
          {done === 'approved' ? '回到终端即可继续使用，这个页面可以关闭了。' : '该设备不会获得访问权限。'}
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="授权命令行登录">
      {me.data && <p className="mb-4 text-sm text-ink-2">当前账号：{me.data.name}</p>}
      {!submitted || info.isError ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError('');
            setSubmitted(code.trim().toUpperCase());
          }}
        >
          {info.isError && <div className="mb-3 rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700">{errorMessage(info.error)}</div>}
          <label className="mb-1.5 block text-[13px] text-ink-2">输入终端里显示的验证码</label>
          <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" className="h-10 text-center font-mono text-base tracking-widest" />
          <Button type="submit" variant="primary" className="mt-3 h-10 w-full" disabled={!code.trim()}>
            继续
          </Button>
        </form>
      ) : info.data ? (
        <div>
          <div className="rounded-lg bg-canvas p-4 text-center">
            <div className="font-mono text-xl tracking-widest">{info.data.userCode}</div>
            <div className="mt-1 text-[13px] text-ink-3">{info.data.clientName}</div>
          </div>
          <p className="mt-4 text-sm text-ink-2">请确认验证码与终端显示一致。授权后，该设备可以用你的身份读写 VSpace。</p>
          {error && <div className="mt-3 rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
          <div className="mt-5 flex gap-2">
            <Button className="h-10 flex-1" onClick={() => void decide('deny')}>
              拒绝
            </Button>
            <Button variant="primary" className="h-10 flex-1" onClick={() => void decide('approve')}>
              授权
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-ink-3">正在核对验证码…</p>
      )}
    </AuthCard>
  );
}

export function ConsentPage() {
  const [params] = useSearchParams();
  const me = useAuthed();
  const query = Object.fromEntries(params.entries());
  const client = useQuery({
    queryKey: ['oauth-client', query.client_id, query.redirect_uri],
    enabled: !!me.data,
    queryFn: () => api.get<{ name: string }>('/api/oauth/client', { client_id: query.client_id, redirect_uri: query.redirect_uri }),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      const res = await api.post<{ redirect: string }>('/api/oauth/decision', { ...query, approve });
      window.location.assign(res.redirect);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <AuthCard title="授权 Agent 访问">
      {client.isError ? (
        <div className="rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700">{errorMessage(client.error)}</div>
      ) : !client.data ? (
        <p className="text-sm text-ink-3">加载中…</p>
      ) : (
        <>
          <p className="text-sm text-ink-2">
            <span className="font-medium text-ink">{client.data.name}</span> 请求以
            {me.data ? `「${me.data.name}」` : '你'}的身份访问 VSpace：
          </p>
          <ul className="mt-3 space-y-1.5 text-sm text-ink-2">
            <li>· 查看想法、需求、任务和讨论</li>
            <li>· 创建和更新内容、发表评论</li>
          </ul>
          <p className="mt-3 text-[12px] text-ink-3">所有操作都会记录为通过 Agent 完成，可在「设置」里随时撤销。</p>
          {error && <div className="mt-3 rounded-md bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
          <div className="mt-5 flex gap-2">
            <Button className="h-10 flex-1" disabled={busy} onClick={() => void decide(false)}>
              拒绝
            </Button>
            <Button variant="primary" className="h-10 flex-1" disabled={busy} onClick={() => void decide(true)}>
              授权
            </Button>
          </div>
        </>
      )}
    </AuthCard>
  );
}
