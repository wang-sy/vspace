// 设置：时区、通知、Agent 接入（MCP / 命令行）与已授权的访问令牌。
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { ApiTokenView } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { authErrors } from '../lib/auth-errors.ts';
import { useAction, useMe } from '../lib/hooks.ts';
import { relativeTime } from '../lib/time.ts';
import { skillInstallCommand } from '../lib/skill-install.ts';
import { Icon } from '../components/Icon.tsx';
import { fieldButton, Picker } from '../components/Picker.tsx';
import { toast } from '../components/toast.tsx';
import { Avatar, Button, Checkbox, EmptyState, Loading, PageHeader, Prop, Section } from '../components/ui.tsx';

function timezones(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  return intl.supportedValuesOf?.('timeZone') ?? ['Asia/Shanghai', 'Asia/Tokyo', 'Asia/Singapore', 'Europe/London', 'America/Los_Angeles', 'UTC'];
}

function CodeLine({ text, wrap = false }: { text: string; wrap?: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-canvas px-3 py-2 font-mono text-[13px]">
      <span className={wrap ? "min-w-0 flex-1 whitespace-pre-wrap break-words" : "min-w-0 flex-1 overflow-x-auto whitespace-nowrap"}>{text}</span>
      <button
        type="button"
        aria-label="复制"
        className="shrink-0 rounded px-1.5 py-0.5 text-[12px] text-ink-3 hover:bg-line hover:text-ink"
        onClick={() => {
          if (!navigator.clipboard) return toast('请选中命令并手动复制', 'error');
          void navigator.clipboard.writeText(text).then(() => toast('已复制')).catch(() => toast('请选中命令并手动复制', 'error'));
        }}
      >
        复制
      </button>
    </div>
  );
}

export function SettingsPage() {
  const me = useMe();
  const [params] = useSearchParams();
  const linkError = params.get('feishuError');
  const feishu = useQuery({
    queryKey: ['me', 'feishu-link'],
    queryFn: () => api.get<{ available: boolean; linked: boolean }>('/api/me/feishu-link'),
  });
  const tokens = useQuery({ queryKey: ['tokens'], queryFn: () => api.get<ApiTokenView[]>('/api/tokens') });
  const save = useAction((patch: { timezone?: string; notifyEnabled?: boolean }) => api.patch('/api/me', patch), { success: '已保存' });
  const revoke = useAction((id: string) => api.del(`/api/tokens/${id}`), { success: '已撤销' });
  const origin = window.location.origin;
  const skillUrl = origin + '/downloads/vspace/SKILL.md';
  const cliUrl = origin + '/downloads/vspace/vspace-cli.tgz';
  if (!me.data) return <Loading />;
  const m = me.data;

  return (
    <>
      <PageHeader title="设置" />
      <Section title="个人">
        <div className="rounded-lg border border-line bg-white p-4">
          <div className="mb-3 flex items-center gap-3">
            <Avatar user={m} size={36} />
            <div>
              <div className="font-medium">{m.name}</div>
              {m.email && <div className="text-[13px] text-ink-3">{m.email}</div>}
            </div>
          </div>
          <Prop label="时区">
            <Picker
              button={
                <>
                  {m.timezone}
                  <Icon name="chevronDown" size={12} className="text-ink-3" />
                </>
              }
              buttonClassName={fieldButton}
              searchable
              options={timezones().map((z) => ({ value: z, label: z }))}
              selected={[m.timezone]}
              onPick={(timezone) => save.mutate({ timezone })}
            />
          </Prop>
          <Prop label="飞书通知">
            <div className="pt-1">
              <Checkbox checked={m.notifyEnabled} onChange={(notifyEnabled) => save.mutate({ notifyEnabled })} label="通过飞书私聊接收与我有关的关键进展、指派、验收和 @ 提醒" />
            </div>
          </Prop>
          {feishu.data?.available && <Prop label="飞书账号">
            <div className="space-y-2 pt-1">
              {feishu.data.linked ? <span className="text-sm text-ink-2">已关联 VSpace 飞书账号</span> : (
                <form method="post" action="/auth/feishu/link">
                  <p className="mb-2 text-sm text-ink-2">用本企业的飞书账号关联当前成员「{m.name}」。</p>
                  <Button type="submit" size="sm">关联 VSpace 飞书账号</Button>
                </form>
              )}
              {linkError && <p role="alert" className="text-sm text-danger">{authErrors[linkError] ?? '飞书关联失败，请重试。'}</p>}
            </div>
          </Prop>}
        </div>
      </Section>

      <Section title="让 Agent 使用 VSpace">
        <div className="space-y-5 rounded-lg border border-line bg-white p-4 text-sm">
          <div>
            <div className="mb-1 flex items-center gap-2 font-medium">
              <Icon name="bot" size={16} /> MCP 连接
            </div>
            <p className="mb-2 text-[13px] text-ink-3">在 Agent 里添加一个远程 MCP 服务器，首次连接时会跳到这里请你授权。</p>
            <CodeLine text={`${origin}/mcp`} />
            <p className="mt-2 mb-1 text-[13px] text-ink-3">Codex</p>
            <CodeLine text={`codex mcp add vspace --url ${origin}/mcp`} />
            <p className="mt-2 mb-1 text-[13px] text-ink-3">Claude Code</p>
            <CodeLine text={`claude mcp add --transport http vspace ${origin}/mcp`} />
          </div>
          <div>
            <div className="mb-1 font-medium">Codex 团队 Skill</div>
            <p className="mb-2 text-[13px] text-ink-3">在本机终端运行这条命令，安装或更新团队协作说明。</p>
            <CodeLine text={skillInstallCommand(skillUrl)} />
            <a className="mt-1 inline-block text-primary-600" href={skillUrl} download="SKILL.md">下载 SKILL.md</a>
            <p className="mt-2 text-[13px] text-ink-3">新开一个 Codex 对话，输入“用 VSpace 查我待验收的任务”验证接入。</p>
            <p className="mt-3 mb-1 text-[13px] text-ink-3">团队项目可将这段指引加入仓库的 AGENTS.md。</p>
            <CodeLine wrap text="本项目用 VSpace 跟进团队工作。接手、推进、交接和验收共享事项时使用 vspace Skill，先找到现有事项，按实际证据同步状态。只读请求保持只读。" />
          </div>
          <div>
            <div className="mb-1 flex items-center gap-2 font-medium">
              <Icon name="terminal" size={16} /> 命令行
            </div>
            <p className="mb-2 text-[13px] text-ink-3">需要 Node.js 22 或更高版本。安装后运行登录命令，在浏览器中确认设备码。</p>
            <div className="space-y-1.5">
              <CodeLine text={`npm install -g '${cliUrl}'`} />
              <CodeLine text={`vspace login --server ${origin}`} />
              <CodeLine text="vspace mine" />
            </div>
            <a className="mt-1 inline-block text-primary-600" href={cliUrl} download="vspace-cli.tgz">下载 CLI 安装包</a>
          </div>
        </div>
      </Section>

      <Section title="已授权的访问" count={tokens.data?.length}>
        {tokens.isLoading ? (
          <Loading />
        ) : !tokens.data?.length ? (
          <EmptyState compact icon="bot" title="还没有授权过 Agent 或命令行" />
        ) : (
          <div className="divide-y divide-line rounded-lg border border-line bg-white">
            {tokens.data.map((t) => (
              <div key={t.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                <Icon name={t.kind === 'mcp' ? 'bot' : 'terminal'} size={16} className="text-ink-3" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{t.clientName}</div>
                  <div className="text-[12px] text-ink-3">
                    {t.kind === 'mcp' ? 'MCP' : '命令行'} · 授权于 {relativeTime(t.createdAt)}
                    {t.lastUsedAt ? ` · 最近使用 ${relativeTime(t.lastUsedAt)}` : ' · 尚未使用'}
                  </div>
                </div>
                <Button size="sm" variant="danger" onClick={() => revoke.mutate(t.id)}>
                  撤销
                </Button>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}
