// 系统事件的可读展示，以及跨节点的动态流。
import { Link } from 'react-router-dom';
import type { Comment, NodeRef } from '@vspace/core/contracts';
import { describeEvent, NODE_TYPE_LABELS } from '@vspace/core/contracts';
import { Avatar, cx, EmptyState, Time } from './ui.tsx';
import { Icon } from './Icon.tsx';

export function nodePath(node: { type: string; id: string }): string {
  if (node.type === 'topic') return `/topics/${node.id}`;
  if (node.type === 'idea') return `/ideas/${node.id}`;
  if (node.type === 'requirement') return `/requirements/${node.id}`;
  return `/tasks/${node.id}`;
}

export function NodeLink({ node, className }: { node: NodeRef; className?: string }) {
  return (
    <Link to={nodePath(node)} className={cx('font-medium text-ink hover:text-accent-600', className)}>
      {node.title}
    </Link>
  );
}

const MERGE_WINDOW_MS = 2 * 60_000;

/** 同一人在两分钟内对同一节点的连续系统变更合并成一行（例如新建时顺手填的字段）。 */
export function mergeSystem(list: Comment[]): Comment[] {
  const out: Comment[] = [];
  for (const c of list) {
    const prev = out[out.length - 1];
    if (
      prev &&
      c.kind === 'system' &&
      prev.kind === 'system' &&
      prev.node.id === c.node.id &&
      (prev.actor?.id ?? null) === (c.actor?.id ?? null) &&
      Math.abs(new Date(c.createdAt).getTime() - new Date(prev.createdAt).getTime()) < MERGE_WINDOW_MS &&
      c.event?.kind === 'changed' &&
      (prev.event?.kind === 'changed' || prev.event?.kind === 'created')
    ) {
      out[out.length - 1] = { ...prev, body: `${eventText(prev)}；${eventText(c)}`, event: null };
      continue;
    }
    out.push(c);
  }
  return out;
}

export function eventText(c: Comment): string {
  if (c.event) return describeEvent(c.event, c.node.type);
  return c.body;
}

function actorName(c: Comment) {
  return c.actor?.name ?? '系统';
}

/** 一行系统事件：头像 + 谁 + 做了什么 + 时间。 */
export function SystemLine({ comment, showNode }: { comment: Comment; showNode?: boolean }) {
  return (
    <div className="flex items-start gap-2 py-1 text-[13px] text-ink-2">
      <span className="mt-0.5">
        {comment.actor ? <Avatar user={comment.actor} size={16} /> : <Icon name="sparkle" size={16} className="text-ink-3" />}
      </span>
      <div className="min-w-0 flex-1 leading-relaxed">
        <span className="font-medium text-ink">{actorName(comment)}</span>
        {comment.via === 'agent' && <span className="text-ink-3">（通过 Agent）</span>} {eventText(comment)}
        {showNode && (
          <>
            <span className="mx-1 text-ink-3">·</span>
            <NodeLink node={comment.node} className="font-normal" />
          </>
        )}
        <span className="mx-1 text-ink-3">·</span>
        <Time iso={comment.createdAt} className="text-ink-3" />
      </div>
    </div>
  );
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (t === start) return '今天';
  if (t === start - 86400000) return '昨天';
  return d.getFullYear() === now.getFullYear()
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function snippet(text: string, max = 140) {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 动态流：按天分组，系统事件一句话，评论显示摘要，点击跳到原处。 */
export function ActivityFeed({ items, empty = '暂无动态' }: { items: Comment[]; empty?: string }) {
  if (!items.length) return <EmptyState compact title={empty} />;
  const merged = mergeSystem(items);
  const groups: { day: string; items: Comment[] }[] = [];
  for (const c of merged) {
    const day = dayLabel(c.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(c);
    else groups.push({ day, items: [c] });
  }
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={g.day}>
          <div className="mb-1 text-[12px] font-medium text-ink-3">{g.day}</div>
          <div className="rounded-lg border border-line bg-white px-3 py-1.5">
            {g.items.map((c) =>
              c.kind === 'system' ? (
                <SystemLine key={c.id} comment={c} showNode />
              ) : (
                <FeedComment key={c.id} comment={c} />
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function FeedComment({ comment }: { comment: Comment }) {
  return (
    <div className="flex items-start gap-2 py-1.5 text-[13px]">
      <Avatar user={comment.author} size={16} />
      <div className="min-w-0 flex-1">
        <div className="text-ink-2">
          <span className="font-medium text-ink">{comment.author?.name ?? '已删除用户'}</span>
          {comment.isDecision ? ' 记录了决策' : ' 评论了'}
          {' '}
          <span className="text-ink-3">{NODE_TYPE_LABELS[comment.node.type]}</span>{' '}
          <NodeLink node={comment.node} className="font-normal" />
          <span className="text-ink-3">
            {' · '}
            <Time iso={comment.createdAt} />
          </span>
        </div>
        <Link
          to={`${nodePath(comment.node)}#c-${comment.id}`}
          className={cx(
            'mt-0.5 block rounded px-2 py-1 text-ink-2 hover:bg-canvas',
            comment.isDecision ? 'border-l-2 border-accent-500 bg-accent-50/60' : 'bg-canvas/60',
          )}
        >
          {comment.retracted ? <span className="text-ink-3">此评论已撤回</span> : snippet(comment.body)}
        </Link>
      </div>
    </div>
  );
}

/** 决策列表项。 */
export function DecisionItem({ comment, showNode = true }: { comment: Comment; showNode?: boolean }) {
  const superseded = !!comment.supersededBy;
  return (
    <Link
      to={`${nodePath(comment.node)}#c-${comment.id}`}
      className="block border-b border-line-2 px-3 py-2.5 last:border-b-0 hover:bg-canvas"
    >
      <div className={cx('text-sm leading-relaxed', superseded && 'text-ink-3 line-through decoration-ink-3/40')}>
        {snippet(comment.body, 240)}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
        <span>{(comment.deciders.length ? comment.deciders : comment.author ? [comment.author] : []).map((u) => u.name).join('、')}</span>
        <span>决定于</span>
        <Time iso={comment.decidedAt ?? comment.createdAt} />
        {superseded && <span className="text-amber-700">· 已被新决策取代</span>}
      </div>
      {showNode && (
        <div className="mt-0.5 truncate text-[12px] text-ink-3">
          {NODE_TYPE_LABELS[comment.node.type]}「{comment.node.title}」
        </div>
      )}
    </Link>
  );
}
