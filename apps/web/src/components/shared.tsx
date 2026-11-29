import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from './Badge';
import { Avatar } from './Avatar';
import { SearchSelect } from './SearchSelect';
import { Panel } from './Panel';
import { SystemEvent } from './SystemEvent';
import { RelativeTime } from './RelativeTime';
export { Badge } from './Badge';
export { Panel } from './Panel';
import { useAction, useData } from '../hooks/data';
export { useAction, useData } from '../hooks/data';
export { api } from '../api/client';

export type Row = Record<string, any>;

export const labels: Record<string, string> = {
  topic: 'Topic',
  requirement: '需求',
  task: '任务',
  idea: '想法',
};

export const states: Record<string, string[]> = {
  requirement: [
    '待排期',
    '待开始',
    '进行中',
    '验收中',
    '待上线',
    '灰度中',
    '已完成',
    '已暂停',
    '已取消',
  ],
  task: ['待开始', '进行中', '待验收', '验收中', '已完成', '已取消'],
  idea: ['待讨论', '讨论中', '已有结论', '已转需求', '已关闭'],
};

export const date = (v?: string) => (v ? <RelativeTime value={v} /> : '—');

export const url = (n: Row) => `/${n.kind}/${n.id}`;

export function Name({ id }: { id?: string }) {
  const { data } = useData('/api/users');
  return (
    <>
      {(data as Row[] | undefined)?.find((x) => x.id === id)?.name ||
        (id === 'system' ? '系统' : id ? '团队成员' : '未指定')}
    </>
  );
}

export function UserAvatar({ id }: { id?: string }) {
  const { data } = useData('/api/users');
  const name = (data as Row[] | undefined)?.find((user) => user.id === id)?.name || (id ? '团队成员' : '未指定');
  return <span className="user-avatar"><Avatar name={name} size="small" /><span>{name}</span></span>;
}

export function Quick({
  kind,
  extra = {},
  onDone,
}: {
  kind: string;
  extra?: Row;
  onDone?: () => void;
}) {
  const [title, setTitle] = useState('');
  const a = useAction();
  return (
    <form
      className="quick"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!title.trim()) return;
        await a.mutateAsync({ path: `/api/${kind}`, data: { title, ...extra } });
        setTitle('');
        onDone?.();
      }}
    >
      <input
        aria-label={`新建${labels[kind]}标题`}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={`输入标题，快速新建${labels[kind]}`}
      />
      <button disabled={a.isPending}>新建</button>
    </form>
  );
}

export function Status({ n }: { n: Row }) {
  const a = useAction();
  if (n.kind === 'topic') return <Badge>{n.archived ? '已归档' : '进行中'}</Badge>;
  function changeStatus(status: string) {
    let reason: string | null = null;
    if (['已暂停', '已取消'].includes(status) && n.kind === 'requirement') {
      reason = prompt('请填写原因');
      if (!reason) return;
    }
    if (['已有结论', '已关闭'].includes(status) && n.kind === 'idea' && !n.conclusion) {
      const conclusion = prompt('请填写结论');
      if (!conclusion) return;
      a.mutate({ path: `/api/${n.kind}/${n.id}`, method: 'PATCH', data: { status, conclusion } });
      return;
    }
    a.mutate({ path: `/api/${n.kind}/${n.id}`, method: 'PATCH', data: { status, ...(reason ? { reason } : {}) } });
  }
  return <details className="status-menu"><summary aria-label={`${n.title}状态`} className="status">{n.status} ⌄</summary>
    <div className="status-options">{(states[n.kind] || [n.status]).map((state) => <button type="button" key={state} onClick={(event) => {
      event.currentTarget.closest('details')?.removeAttribute('open');
      if (state !== n.status) changeStatus(state);
    }}>{state}</button>)}</div></details>;

}

export function Rows({
  items = [],
  empty = '还没有事项，新增一项开始协作。',
  readOnly = false,
}: {
  items?: Row[];
  empty?: string;
  readOnly?: boolean;
}) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return (
    <div className="rows">
      {items.map((n) => (
        <div className="row" key={n.id}>
          <div className="row-main">
            <Link className="row-title" to={url(n)}>
              {n.title}
            </Link>
            <div className="meta">
              {labels[n.kind]} · <Name id={n.assigneeId || n.ownerId} />{' '}
              {n.planEnd && <> · 预计 {n.planEnd}</>}{' '}
              {n.delayCount > 0 && <> · 延期 {n.delayCount} 次</>}
            </div>
          </div>
          <div className="row-actions">
            {n.blocked && <Badge tone="danger">阻塞 · {n.blockedReason}</Badge>}
            {n.priority && (
              <Badge tone={n.priority === 'P0' ? 'danger' : n.priority === 'P1' ? 'warm' : ''}>
                {n.priority}
              </Badge>
            )}
            {n.kind !== 'topic' && (readOnly ? <Badge>{n.status}</Badge> : <Status n={n} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  return error ? <div className="error">{(error as Error).message}，请刷新重试。</div> : null;
}

export function CommentsBrief({ items = [] }: { items?: Row[] }) {
  return items.length ? (
    <div className="rows">
      {items.slice(0, 10).map((c) => (
        <div className="row" key={c.id}>
          <Link to={`/${c.nodeKind}/${c.nodeId}#comment-${c.id}`}>
            {c.retracted ? '已撤回' : c.content}
          </Link>
          <span className="meta">{date(c.createdAt)}</span>
        </div>
      ))}
    </div>
  ) : (
    <p className="empty">还没有记录，开始讨论吧。</p>
  );
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
    </div>
  );
}

export function Board({ items, kind }: { items: Row[]; kind: string }) {
  return (
    <div className="board">
      {states[kind].map((s) => (
        <div className="column" key={s}>
          <b>
            {s} <span>{items.filter((n) => n.status === s).length}</span>
          </b>
          {items
            .filter((n) => n.status === s)
            .map((n) => (
              <div className="board-card" key={n.id}>
                <Link to={url(n)}>{n.title}</Link>
                <div>
                  <Badge>{n.priority}</Badge> {n.blocked && <Badge tone="danger">阻塞</Badge>}
                </div>
                <Status n={n} />
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

export function Fields({ n, update }: { n: Row; update: (x: Row) => void }) {
  const users = useData('/api/users');
  const topics = useData('/api/topic');
  const reqs = useData('/api/requirement');
  const userOptions = (users.data as Row[]) || [];
  return (
    <div className="field-grid">
      {n.kind !== 'topic' && n.kind !== 'idea' && (
        <>
          <label>
            类型
            <select value={n.type || ''} onChange={(e) => update({ type: e.target.value })}>
              {(n.kind === 'task'
                ? ['任务', 'Bug']
                : n.kind === 'requirement'
                  ? ['产品需求', '技术需求', 'Bug']
                  : ['']
              ).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          {n.kind !== 'idea' && (
            <label>
              优先级
              <select
                value={n.priority || 'P2'}
                onChange={(e) => update({ priority: e.target.value })}
              >
                {['P0', 'P1', 'P2', 'P3'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {n.kind !== 'idea' && n.kind !== 'topic' && (
        <div className="property-row"><span>Topic</span><SearchSelect label="Topic" value={n.topicId || ''} disabled={n.kind === 'task' && !!n.requirementId}
          options={[{ value: '', label: '无 Topic' }, ...((topics.data as Row[]) || []).map((item) => ({ value: item.id, label: item.title }))]}
          onChange={(value) => update({ topicId: value || null })} /></div>
      )}
      {n.kind === 'task' && (
        <div className="property-row"><span>所属需求</span><SearchSelect label="所属需求" value={n.requirementId || ''}
          options={[{ value: '', label: '无需求' }, ...((reqs.data as Row[]) || []).map((item) => ({ value: item.id, label: item.title }))]}
          onChange={(value) => update({ requirementId: value || null })} /></div>
      )}
      {(n.kind === 'task' ? ['assigneeId', 'reviewerId'] : ['ownerId']).map((field) => {
        const label = field === 'assigneeId' ? '执行人' : field === 'reviewerId' ? '验收人' : n.kind === 'idea' ? '提出人' : '负责人';
        return <div className="property-row" key={field}><span>{label}</span><SearchSelect label={label} value={n[field] || ''}
          options={[{ value: '', label: '未指定' }, ...userOptions.map((user) => ({ value: user.id, label: user.name }))]}
          onChange={(value) => update({ [field]: value || null })} /></div>;
      })}
      {n.kind === 'requirement' && (
        <div className="participant-field">
          <span>参与人</span>
          <div>
            {(n.participantIds || []).map((id: string) => (
              <button
                className="chip"
                key={id}
                onClick={() =>
                  update({ participantIds: n.participantIds.filter((x: string) => x !== id) })
                }
              >
                <Name id={id} /> ×
              </button>
            ))}
            <select
              aria-label="添加参与人"
              value=""
              onChange={(e) => {
                if (e.target.value)
                  update({ participantIds: [...(n.participantIds || []), e.target.value] });
              }}
            >
              <option value="">＋ 添加</option>
              {userOptions
                .filter((u) => !(n.participantIds || []).includes(u.id))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
      )}
      {['requirement', 'topic'].includes(n.kind) && (
        <label>
          飞书群 <span className="meta">用于发送团队通知</span>
          <input
            value={n.chatId || ''}
            placeholder="选填"
            onChange={(e) => update({ chatId: e.target.value || null })}
          />
        </label>
      )}
      {['task', 'requirement'].includes(n.kind) && (
        <button
          className="secondary"
          onClick={() => {
            if (n.blocked) update({ blocked: false, blockedReason: null });
            else {
              const reason = prompt('阻塞原因');
              if (reason) update({ blocked: true, blockedReason: reason });
            }
          }}
        >
          {n.blocked ? '解除阻塞' : '标记阻塞'}
        </button>
      )}
      {n.kind === 'topic' && (
        <details>
          <summary>更多操作</summary>
          <button
            className="secondary"
            onClick={() => {
              if (n.archived || confirm('确定归档此 Topic？')) update({ archived: !n.archived });
            }}
          >
            {n.archived ? '恢复 Topic' : '归档 Topic'}
          </button>
        </details>
      )}
    </div>
  );
}

export function TagPicker({ n, refs }: { n: Row; refs: Row[] }) {
  const { data } = useData('/api/tags');
  const a = useAction();
  const active = refs.map((x) => x.tagId);
  return (
    <div className="tag-picker">
      <div className="meta">标签</div>
      {((data as Row[]) || [])
        .filter((t) => active.includes(t.id))
        .map((t) => (
          <button
            className="chip"
            key={t.id}
            onClick={() =>
              a.mutate({ path: `/api/nodes/${n.id}/tags`, data: { tagId: t.id, active: false } })
            }
          >
            {t.name} ×
          </button>
        ))}
      <select
        aria-label="添加标签"
        value=""
        onChange={(e) => {
          if (e.target.value)
            a.mutate({ path: `/api/nodes/${n.id}/tags`, data: { tagId: e.target.value } });
        }}
      >
        <option value="">＋ 添加标签</option>
        {((data as Row[]) || [])
          .filter((t) => !t.archived && !active.includes(t.id))
          .map((t) => (
            <option value={t.id} key={t.id}>
              {t.name}
            </option>
          ))}
      </select>
    </div>
  );
}

export function History({ id }: { id: string }) {
  const { data } = useData(`/api/nodes/${id}/history?field=status`);
  return (
    <details>
      <summary>状态流转记录</summary>
      {((data as Row[]) || []).map((c) => (
        <SystemEvent key={c.id} event={c} node={{ id }} />
      ))}
    </details>
  );
}

export function AttachTask({ requirementId }: { requirementId: string }) {
  const { data } = useData('/api/task');
  const a = useAction();
  return (
    <select
      aria-label="关联已有任务"
      value=""
      onChange={(e) => {
        if (e.target.value)
          a.mutate({
            path: `/api/task/${e.target.value}`,
            method: 'PATCH',
            data: { requirementId },
          });
      }}
    >
      <option value="">＋ 挂入已有任务</option>
      {((data as Row[]) || [])
        .filter((x) => x.requirementId !== requirementId)
        .map((x) => (
          <option key={x.id} value={x.id}>
            {x.title}
          </option>
        ))}
    </select>
  );
}

export function Related({ node }: { node: Row }) {
  const [kind, setKind] = useState('requirement');
  const { data } = useData(`/api/${kind}`);
  const a = useAction();
  return (
    <div className="inline">
      <select value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="requirement">需求</option>
        <option value="task">任务</option>
        <option value="idea">想法</option>
      </select>
      <select
        value=""
        onChange={(e) => {
          if (e.target.value)
            a.mutate({ path: '/api/links', data: { leftId: node.id, rightId: e.target.value } });
        }}
      >
        <option value="">＋ 添加关联</option>
        {((data as Row[]) || [])
          .filter((n) => n.id !== node.id)
          .map((n) => (
            <option value={n.id} key={n.id}>
              {n.title}
            </option>
          ))}
      </select>
    </div>
  );
}

export function TopicBody({
  node,
  tab,
  setTab,
}: {
  node: Row;
  tab: string;
  setTab: (s: string) => void;
}) {
  const { data: r } = useData(`/api/requirement?topicId=${node.id}`);
  const { data: t } = useData(`/api/task?topicId=${node.id}`);
  const { data: dec } = useData(`/api/decisions?topicId=${node.id}`);
  const [all, setAll] = useState(false);
  const [board, setBoard] = useState(false);
  return (
    <>
      <div className="tabs">
        {['需求', '任务', '时间线', '最近动态', '决策'].map((s) => (
          <button key={s} className={tab === s ? 'active' : ''} onClick={() => setTab(s)}>
            {s}
          </button>
        ))}
      </div>
      <Panel
        title={tab}
        aside={
          ['需求', '任务'].includes(tab) && (
            <button className="secondary" onClick={() => setBoard(!board)}>
              {board ? '列表视图' : '看板视图'}
            </button>
          )
        }
      >
        {tab === '需求' && (
          <>
            <Quick kind="requirement" extra={{ topicId: node.id }} />
            {board ? (
              <Board kind="requirement" items={(r as Row[]) || []} />
            ) : (
              <Rows items={(r as Row[]) || []} />
            )}
          </>
        )}
        {tab === '任务' && (
          <>
            <Quick kind="task" extra={{ topicId: node.id }} />
            <label>
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{' '}
              包含需求下的全部任务
            </label>
            {board ? (
              <Board
                kind="task"
                items={((t as Row[]) || []).filter((x) => all || !x.requirementId)}
              />
            ) : (
              <Rows items={((t as Row[]) || []).filter((x) => all || !x.requirementId)} />
            )}
          </>
        )}
        {tab === '时间线' && (
          <Rows
            items={[...((r as Row[]) || [])].sort((a, b) =>
              (a.planStart || '9999').localeCompare(b.planStart || '9999'),
            )}
          />
        )}
        {tab === '最近动态' && (
          <Rows
            items={[...((r as Row[]) || []), ...((t as Row[]) || [])].sort((a, b) =>
              b.lastActivityAt.localeCompare(a.lastActivityAt),
            )}
          />
        )}
        {tab === '决策' && <CommentsBrief items={(dec as Row[]) || []} />}
      </Panel>
    </>
  );
}

export function CommentStream({ detail }: { detail: Row }) {
  const [content, setContent] = useState('');
  const [decision, setDecision] = useState(false);
  const [filter, setFilter] = useState<'all' | 'comments' | 'decisions'>('all');
  const [reply, setReply] = useState('');
  const [replyText, setReplyText] = useState('');
  const a = useAction();
  const users = useData('/api/users');
  const [mentions, setMentions] = useState<string[]>([]);
  const all = detail.comments as Row[];
  const hasExplicitCreation = all.some((c) => c.nodeId === detail.node.id && c.system && c.payload?.field === 'created');
  const initialization = all.filter(
    (c) =>
      c.system &&
      !hasExplicitCreation &&
      !c.parentId &&
      c.nodeId === detail.node.id &&
      c.payload?.oldValue == null &&
      detail.node.createdAt &&
      c.payload?.actor === detail.node.createdBy &&
      Math.abs(new Date(c.createdAt).getTime() - new Date(detail.node.createdAt).getTime()) < 1000,
  );
  const systemEvents = all.filter((c) => c.system && !c.parentId && !c.payload?.initial && !initialization.includes(c));
  if (initialization.length)
    systemEvents.unshift({
      ...initialization[0],
      payload: { field: 'created', actor: detail.node.createdBy },
    });
  async function send(parentId?: string) {
    const node = parentId ? all.find((c) => c.id === parentId) : detail.node;
    await a.mutateAsync({
      path: '/api/comments',
      data: {
        node: { kind: node.nodeKind || node.kind, id: node.nodeId || node.id },
        content: parentId ? replyText : content,
        parentId,
        decision: parentId ? false : decision,
        mentions,
      },
    });
    setContent('');
    setReply('');
    setReplyText('');
    setMentions([]);
    setDecision(false);
  }
  function comment(c: Row) {
    return (
      <div className="comment" id={`comment-${c.id}`} key={c.id}>
        <div className="comment-top">
          <UserAvatar id={c.authorId} />
          <span>{date(c.createdAt)}</span>
          {c.system && <Badge>系统</Badge>}
          {c.decision && <Badge tone="blue">决策 {c.supersededBy ? '· 已被取代' : ''}</Badge>}
          {c.resolved && <Badge>已解决</Badge>}
        </div>
        <div className="comment-content">{c.retracted ? '已撤回' : c.content}</div>
        {!c.retracted &&
          (c.links || []).map((link: string) => (
            <a className="link-card" href={link} target="_blank" rel="noreferrer" key={link}>
              ↗ {link}
            </a>
          ))}
        <details className="comment-menu">
          <summary aria-label="评论操作">⋯</summary>
          <div className="comment-actions">
            <button onClick={() => setReply(reply === c.id ? '' : c.id)}>回复</button>
            {!c.parentId && (
              <button
                onClick={() =>
                  a.mutate({
                    path: `/api/comments/${c.id}/resolve`,
                    data: { resolved: !c.resolved },
                  })
                }
              >
                {c.resolved ? '重新打开' : '标记已解决'}
              </button>
            )}
            <button
              onClick={() =>
                a.mutate({
                  path: `/api/comments/${c.id}/decision`,
                  data: { decision: !c.decision },
                })
              }
            >
              {c.decision ? '取消决策' : '标记决策'}
            </button>
            {c.decision && !c.supersededBy && (
              <button
                onClick={() => {
                  const id = prompt('输入取代此决策的新决策评论 ID');
                  if (id)
                    a.mutate({
                      path: `/api/comments/${c.id}/decision`,
                      data: { supersededBy: id },
                    });
                }}
              >
                标记被取代
              </button>
            )}
            {!c.system && !c.retracted && (
              <>
                <button
                  onClick={() => {
                    const value = prompt('编辑评论', c.content);
                    if (value)
                      a.mutate({
                        path: `/api/comments/${c.id}`,
                        method: 'PATCH',
                        data: { content: value },
                      });
                  }}
                >
                  编辑
                </button>
                <button
                  onClick={() => {
                    if (confirm('确定撤回评论？'))
                      a.mutate({ path: `/api/comments/${c.id}/retract` });
                  }}
                >
                  撤回
                </button>
              </>
            )}
            <CommentVersions id={c.id} />
          </div>
        </details>
        {reply === c.id && (
          <div className="reply-form">
            <input
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="写下回复"
            />
            <button disabled={!replyText.trim()} onClick={() => send(c.id)}>
              回复
            </button>
          </div>
        )}
        {!c.parentId && all.some((x) => x.parentId === c.id) && (
          <details>
            <summary>查看 {all.filter((x) => x.parentId === c.id).length} 条回复</summary>
            {all.filter((x) => x.parentId === c.id).map(comment)}
          </details>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="tabs" aria-label="评论筛选">
        {(
          [
            ['all', '全部'],
            ['comments', '仅评论'],
            ['decisions', '仅决策'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            className={filter === value ? 'active' : ''}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="comment-compose">
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="记录进展、讨论、链接或决策…"
        />
        <div className="inline">
          <label>
            <input
              type="checkbox"
              checked={decision}
              onChange={(e) => setDecision(e.target.checked)}
            />{' '}
            标记为决策
          </label>
          <select
            value=""
            aria-label="提及用户"
            onChange={(e) => {
              if (e.target.value && !mentions.includes(e.target.value))
                setMentions([...mentions, e.target.value]);
            }}
          >
            <option value="">@ 提及用户</option>
            {((users.data as Row[]) || []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          {mentions.map((id) => (
            <button
              className="chip"
              key={id}
              onClick={() => setMentions(mentions.filter((x) => x !== id))}
            >
              @<Name id={id} /> ×
            </button>
          ))}
          <button disabled={!content.trim() || a.isPending} onClick={() => send()}>
            发表评论
          </button>
        </div>
      </div>
      {filter === 'all' && systemEvents.length > 0 && (
        <details className="system-events">
          <summary>展开 {systemEvents.length} 条动态</summary>
          {systemEvents.map((c) => (
            <div key={c.id}>
              <SystemEvent event={c} node={detail.node} />
              {all.filter((reply) => reply.parentId === c.id).map(comment)}
            </div>
          ))}
        </details>
      )}
      {all
        .filter((c) => !c.parentId && !c.system && (filter !== 'decisions' || c.decision))
        .map(comment)}
      {!all.length && <p className="empty">还没有评论，开始讨论吧。</p>}
    </>
  );
}

export function CommentVersions({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useData(`/api/comments/${id}/versions`, open);
  return (
    <span>
      <button onClick={() => setOpen(!open)}>{open ? '收起历史' : '编辑历史'}</button>
      {open && (
        <span className="history">
          {((data as Row[]) || []).length
            ? (data as Row[]).map((v) => (
                <span key={v.id}>
                  {date(v.at)}：{v.content}{' '}
                </span>
              ))
            : '暂无历史'}
        </span>
      )}
    </span>
  );
}

export function TagHistory({ id }: { id: string }) {
  const [show, setShow] = useState(false);
  const { data } = useData(`/api/tags/${id}/history`, show);
  return (
    <span>
      <button onClick={() => setShow(!show)}>变更记录</button>
      {show && (
        <span className="history">
          {((data as Row[]) || []).map((x) => (
            <span key={x.id}>
              {date(x.at)} {x.action} <Name id={x.actorId} />{' '}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
