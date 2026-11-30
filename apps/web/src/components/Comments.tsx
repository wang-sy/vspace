// 节点评论流：用户评论、讨论串，以及折叠起来的变更记录。
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import type { Comment, NodeType } from '@vspace/core/contracts';
import { NODE_TYPE_LABELS } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useMe } from '../lib/hooks.ts';
import { Composer, LinkCards, type ComposerValue } from './Composer.tsx';
import { mergeSystem, NodeLink, RestrictedSourceSummary, SystemLine } from './feed.tsx';
import { Icon } from './Icon.tsx';
import { FoldList } from './FoldList.tsx';
import { FOLD_PAGE } from './fold-logic.ts';
import { Markdown } from './Markdown.tsx';
import { Avatar, cx, EmptyState, Loading, Time } from './ui.tsx';

type Block = { kind: 'comment'; comment: Comment } | { kind: 'system'; items: Comment[] };

// Keep a restricted thread in place when it contains a visible reply.
function partitionCommentSources(list: Comment[]) {
  const discussion: Comment[] = [];
  const sourceIds = new Set<string>();
  for (const comment of list) {
    if (comment.restrictedSource && comment.replies.every(reply => reply.restrictedSource)) {
      sourceIds.add(comment.id);
      for (const reply of comment.replies) sourceIds.add(reply.id);
    } else {
      discussion.push(comment);
    }
  }
  return { discussion, sourceIds };
}

function toBlocks(list: Comment[]) {
  const { discussion, sourceIds } = partitionCommentSources(mergeSystem(list));
  const blocks: Block[] = [];
  for (const c of discussion) {
    const last = blocks[blocks.length - 1];
    if (c.kind === 'system' && !c.restrictedSource && !c.replies.length) {
      if (last?.kind === 'system') last.items.push(c);
      else blocks.push({ kind: 'system', items: [c] });
    } else blocks.push({ kind: 'comment', comment: c });
  }
  return { blocks, sourceIds };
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

  const { blocks, sourceIds } = useMemo(() => toBlocks(comments.data ?? []), [comments.data]);
  const target = location.hash.startsWith('#c-') ? location.hash.slice(3) : '';
  const targetIndex = target ? blocks.findIndex(b => b.kind === 'comment' && (b.comment.id === target || b.comment.replies.some(r => r.id === target))) : -1;

  return (
    <section id="follow-up">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
      </div>
      {comments.isLoading ? (
        <Loading />
      ) : blocks.length === 0 && !sourceIds.size ? (
        <EmptyState compact title="还没有讨论" />
      ) : (
        <div className="mb-4">
          <FoldList items={blocks} pageSize={FOLD_PAGE} minimum={targetIndex + 1} render={(b) =>
            b.kind === 'system' ? (
              <SystemBlock key={`s-${b.items[0]!.id}`} items={b.items} nodeId={id} />
            ) : (
              <CommentItem
                key={b.comment.id}
                comment={b.comment}
                nodeId={id}
                onReply={(v) => add.mutateAsync({ ...v, parentId: b.comment.id })}
              />
            )
          } />
          {sourceIds.size > 0 && <RestrictedSourceSummary count={sourceIds.size} id={sourceIds.has(target) ? `c-${target}` : undefined}/>}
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
  const hash = useLocation().hash;
  const { discussion: replies, sourceIds } = partitionCommentSources(comment.replies);
  const target = hash.startsWith('#c-') ? hash.slice(3) : '';
  const targetReply = comment.replies.some(r => r.id === target);
  const [replyToggle, setReplyToggle] = useState<{ hash: string; open: boolean } | null>(null);
  const showReplies = replyToggle?.hash === hash ? replyToggle.open : !comment.resolved || targetReply;
  const setShowReplies = (open: boolean) => setReplyToggle({ hash, open });
  const mine = !!comment.author && comment.author.id === me.data?.id;
  const edit = useAction((v: ComposerValue) =>
    api.patch(`/api/comments/${comment.id}`, { body: v.body, links: v.links }),
  );
  const retract = useAction(() => api.post(`/api/comments/${comment.id}/retract`), { success: '已撤回' });
  const resolve = useAction((resolved: boolean) => api.post(`/api/comments/${comment.id}/resolve`, { resolved }));

  return (
    <div id={`c-${comment.id}`} className={cx('rounded-lg', isReply ? 'py-2' : 'my-2 py-2')}>
      <div className="flex items-start gap-2.5">
        {!comment.restrictedSource && comment.kind === 'user' && <Avatar user={comment.author} size={isReply ? 22 : 26} />}
        <div className="min-w-0 flex-1">
          {comment.restrictedSource ? (
            <RestrictedSourceSummary count={1 + sourceIds.size} id={sourceIds.has(target) ? `c-${target}` : undefined}/>
          ) : comment.kind === 'system' ? (
            <SystemLine comment={comment} showNode={comment.node.id !== nodeId}/>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-2 text-[13px]">
                <span className="font-medium">{comment.author?.name ?? '作者未知'}</span>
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
            </>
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
                  {replies.map((r) => (
                    <CommentItem
                      key={r.id}
                      comment={r}
                      nodeId={nodeId}
                      onReply={onReply}
                      isReply
                    />
                  ))}
                  {!comment.restrictedSource && sourceIds.size > 0 && <RestrictedSourceSummary count={sourceIds.size} id={sourceIds.has(target) ? `c-${target}` : undefined}/>}
                </div>
              )}
            </div>
          )}
          {!comment.restrictedSource && replying && (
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
