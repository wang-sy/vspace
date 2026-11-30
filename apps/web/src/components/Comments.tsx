// 节点评论流：用户评论、讨论串，以及折叠起来的变更记录。
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import type { Comment, NodeType } from '@vspace/core/contracts';
import { NODE_TYPE_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useMe } from '../lib/hooks.ts';
import { Composer, LinkCards, type ComposerValue } from './Composer.tsx';
import { mergeSystem, NodeLink, SystemLine } from './feed.tsx';
import { Icon } from './Icon.tsx';
import { Markdown } from './Markdown.tsx';
import { Avatar, cx, EmptyState, Loading, Time } from './ui.tsx';

type Block = { kind: 'comment'; comment: Comment } | { kind: 'system'; items: Comment[] };

function toBlocks(list: Comment[]): Block[] {
  const blocks: Block[] = [];
  for (const c of mergeSystem(list)) {
    const last = blocks[blocks.length - 1];
    if (c.kind === 'system') {
      if (last?.kind === 'system') last.items.push(c);
      else blocks.push({ kind: 'system', items: [c] });
    } else blocks.push({ kind: 'comment', comment: c });
  }
  return blocks;
}

function SystemBlock({ items, nodeId }: { items: Comment[]; nodeId: string }) {
  const [open, setOpen] = useState(false);
  const collapsible = items.length > 3;
  const shown = collapsible && !open ? items.slice(-2) : items;
  return (
    <div className="py-1 pl-1">
      {collapsible && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mb-0.5 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink-2"
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
          {open ? '收起变更记录' : `还有 ${items.length - 2} 条变更记录`}
        </button>
      )}
      {shown.map((c) => (
        <SystemLine key={c.id} comment={c} showNode={c.node.id !== nodeId} />
      ))}
    </div>
  );
}

export function CommentStream({
  type,
  id,
  title = '讨论',
}: {
  type: NodeType;
  id: string;
  title?: string;
}) {
  const comments = useQuery({
    queryKey: ['comments', type, id],
    queryFn: () => api.get<Comment[]>('/api/comments', { type, id }),
  });
  const add = useAction((v: ComposerValue & { parentId?: string }) =>
    api.post('/api/comments', { node: { type, id }, ...v }),
  );
  const location = useLocation();

  useEffect(() => {
    if (!comments.data || !location.hash.startsWith('#c-')) return;
    const el = document.getElementById(location.hash.slice(1));
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('highlight-flash');
    }
  }, [comments.data, location.hash]);

  const blocks = useMemo(() => toBlocks(comments.data ?? []), [comments.data]);

  return (
    <section>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
      </div>
      {comments.isLoading ? (
        <Loading />
      ) : blocks.length === 0 ? (
        <EmptyState compact title="还没有讨论" />
      ) : (
        <div className="mb-4">
          {blocks.map((b, i) =>
            b.kind === 'system' ? (
              <SystemBlock key={`s${i}-${b.items[0]!.id}`} items={b.items} nodeId={id} />
            ) : (
              <CommentItem
                key={b.comment.id}
                comment={b.comment}
                nodeId={id}
                onReply={(v) => add.mutateAsync({ ...v, parentId: b.comment.id })}
              />
            ),
          )}
        </div>
      )}
      <Composer onSubmit={(v) => add.mutateAsync(v)} />
    </section>
  );
}

function CommentItem({
  comment,
  nodeId,
  onReply,
  isReply,
}: {
  comment: Comment;
  nodeId: string;
  onReply: (v: ComposerValue) => Promise<unknown>;
  isReply?: boolean;
}) {
  const me = useMe();
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showReplies, setShowReplies] = useState(!comment.resolved);
  const mine = me.data?.id === comment.author?.id;
  const edit = useAction((v: ComposerValue) =>
    api.patch(`/api/comments/${comment.id}`, { body: v.body, links: v.links }),
  );
  const retract = useAction(() => api.post(`/api/comments/${comment.id}/retract`), { success: '已撤回' });
  const resolve = useAction((resolved: boolean) => api.post(`/api/comments/${comment.id}/resolve`, { resolved }));

  return (
    <div id={`c-${comment.id}`} className={cx('rounded-lg', isReply ? 'py-2' : 'my-2 py-2')}>
      <div className="flex items-start gap-2.5">
        <Avatar user={comment.author} size={isReply ? 22 : 26} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-[13px]">
            <span className="font-medium">{comment.author?.name ?? '已删除用户'}</span>
            {comment.via === 'agent' && (
              <span className="inline-flex items-center gap-0.5 text-[12px] text-ink-3" title={comment.clientName ?? undefined}>
                <Icon name="bot" size={12} />
                通过 {comment.clientName ?? 'Agent'}
              </span>
            )}
            <Time iso={comment.createdAt} className="text-[12px] text-ink-3" />
            {comment.edited && <span className="text-[12px] text-ink-3">已编辑</span>}
            {comment.node.id !== nodeId && (
              <span className="text-[12px] text-ink-3">
                在{NODE_TYPE_LABELS[comment.node.type]} <NodeLink node={comment.node} className="font-normal text-ink-2" />
              </span>
            )}
            {comment.hasNewReplies && <span className="text-[12px] font-medium text-primary-600">有新回复</span>}
          </div>
          {comment.retracted ? (
            <div className="mt-1 text-[13px] text-ink-3">此评论已撤回</div>
          ) : editing ? (
            <div className="mt-1.5">
              <Composer
                compact
                autoFocus
                initial={comment.body}
                submitLabel="保存"
                onCancel={() => setEditing(false)}
                onSubmit={async (v) => {
                  await edit.mutateAsync(v);
                  setEditing(false);
                }}
              />
            </div>
          ) : (
            <div className="mt-1 text-sm">
              <Markdown text={comment.body} />
              <LinkCards links={comment.links} />
            </div>
          )}
          {!comment.retracted && !editing && (
            <div className="mt-1 flex flex-wrap items-center gap-0.5 text-[12px] text-ink-3">
              {!isReply && (
                <ActionButton onClick={() => setReplying(!replying)} label="回复" />
              )}
              {!isReply && comment.replies.length > 0 && (
                <ActionButton
                  onClick={() => resolve.mutate(!comment.resolved)}
                  label={comment.resolved ? '重新打开' : '标记已解决'}
                />
              )}
              {mine && <ActionButton onClick={() => setEditing(true)} label="编辑" />}
              {mine && <ActionButton onClick={() => retract.mutate()} label="撤回" />}
            </div>
          )}
          {!isReply && comment.replies.length > 0 && (
            <div className="mt-1">
              {comment.resolved && (
                <button
                  type="button"
                  onClick={() => setShowReplies(!showReplies)}
                  className="mb-1 inline-flex items-center gap-1 text-[12px] text-primary-600"
                >
                  <Icon name="check" size={12} />
                  已解决 · {showReplies ? '收起' : `展开 ${comment.replies.length} 条回复`}
                </button>
              )}
              {showReplies && (
                <div className="border-l-2 border-line-2 pl-3">
                  {comment.replies.map((r) => (
                    <CommentItem
                      key={r.id}
                      comment={r}
                      nodeId={nodeId}
                      onReply={onReply}
                      isReply
                    />
                  ))}
                </div>
              )}
            </div>
          )}
          {replying && (
            <div className="mt-2">
              <Composer
                compact
                autoFocus
                placeholder={`回复 ${comment.author?.name ?? ''}`}
                submitLabel="回复"
                onCancel={() => setReplying(false)}
                onSubmit={async (v) => {
                  await onReply(v);
                  setReplying(false);
                  setShowReplies(true);
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ActionButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} className="h-6 rounded px-1.5 hover:bg-line-2 hover:text-ink-2">
      {label}
    </button>
  );
}
