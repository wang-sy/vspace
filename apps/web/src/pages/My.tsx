import { useState } from 'react';

import type { Row } from '../components/shared';
import { useData, useAction, date, Rows, Panel, PageTitle } from '../components/shared';

export function My() {
  const [all, setAll] = useState(false);
  const { data } = useData(`/api/my?includeClosed=${all}`);
  const tokens = useData('/api/tokens');
  const a = useAction();
  const [secret, setSecret] = useState('');
  return (
    <>
      <PageTitle title="我的" subtitle="你的工作、Agent 接入和个人设置" />
      <label className="check">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{' '}
        包含已完成的历史
      </label>
      <div className="grid two">
        {[
          ['我负责的需求', 'requirements'],
          ['我执行的任务', 'tasks'],
          ['等我验收', 'reviews'],
          ['我提出的想法', 'ideas'],
        ].map(([name, key]) => (
          <Panel key={key} title={name}>
            <Rows items={data?.[key] || []} />
          </Panel>
        ))}
      </div>
      <Panel title="Agent 接入">
        <div className="facts">
          <span>MCP 地址</span>
          <code>{window.location.origin}/mcp</code>
          <span>CLI 安装</span>
          <code>npm install -g ./apps/cli</code>
          <span>CLI 登录</span>
          <code>vspace --server {window.location.origin} login</code>
        </div>
        <p>
          <a href="/skill/SKILL.md">下载 Agent Skill ↗</a>
        </p>
      </Panel>
      <Panel
        title="个人 Token"
        aside={
          <button
            onClick={async () => {
              const name = prompt('Token 名称');
              if (name) {
                const r = await a.mutateAsync({ path: '/api/tokens', data: { name } });
                setSecret(r.token);
              }
            }}
          >
            创建 Token
          </button>
        }
      >
        {secret && (
          <div className="warning">
            请立即复制，此 Token 只显示一次：<code>{secret}</code>
            <button className="text" onClick={() => setSecret('')}>
              关闭
            </button>
          </div>
        )}
        {((tokens.data as Row[]) || []).map((t) => (
          <div className="row" key={t.id}>
            <span>
              {t.data?.name} · {t.revoked ? '已吊销' : `有效期至 ${date(t.expiresAt)}`}
            </span>
            {!t.revoked && (
              <button
                className="text"
                onClick={() => {
                  if (confirm('确定吊销此 Token？'))
                    a.mutate({ path: `/api/tokens/${t.id}`, method: 'DELETE' });
                }}
              >
                吊销
              </button>
            )}
          </div>
        ))}
      </Panel>
      <Panel title="个人设置">
        <p className="meta">时区与通知设置暂未提供服务端接口。</p>
      </Panel>
    </>
  );
}
