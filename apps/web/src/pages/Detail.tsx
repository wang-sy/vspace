import { useEffect, useState } from 'react';
import { Link, useParams, useLocation } from 'react-router-dom';

import type { Row } from '../components/shared';
import {
  labels,
  Name,
  useData,
  useAction,
  date,
  Quick,
  Status,
  Badge,
  Rows,
  Panel,
  ErrorBox,
  CommentsBrief,
  Fields,
  TagPicker,
  History,
  AttachTask,
  Related,
  TopicBody,
  CommentStream,
} from '../components/shared';

export function Detail() {
  const { kind = '', id = '' } = useParams();
  const location = useLocation();
  const { data: d, error } = useData(`/api/${kind}/${id}`, !!labels[kind]);
  const [tab, setTab] = useState('需求');
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState('');
  const a = useAction();
  const topics = useData('/api/topic');
  useEffect(() => {
    if (d && location.hash)
      document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [d, location.hash]);
  if (!d) return <ErrorBox error={error} />;
  const n = d.node;
  const topic = ((topics.data as Row[]) || []).find((item) => item.id === n.topicId);
  const blockedEvent = [...(d.comments as Row[])].reverse().find((item) => item.system && item.nodeId === n.id && item.payload?.field === 'blocked' && item.payload?.newValue === true);
  const update = (patch: Row) =>
    a.mutate({ path: `/api/${kind}/${id}`, method: 'PATCH', data: patch });
  return (
    <>
      <div className="breadcrumb">
        <Link to={kind === 'topic' ? '/topics' : kind === 'idea' ? '/ideas' : '/pool'}>
          ← 返回{kind === 'topic' ? ' Topic' : kind === 'idea' ? '想法池' : '需求池'}
        </Link>
      </div>
      <div className="detail-head">
        <div>
          <div className="breadcrumb">
            {topic && <><Link to={`/topic/${topic.id}`}>{topic.title}</Link> / </>}{labels[kind]}
          </div>
          {editingTitle ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (title.trim()) update({ title: title.trim() });
                setEditingTitle(false);
              }}
            >
              <input
                aria-label="编辑标题"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setEditingTitle(false);
                }}
              />
              <button type="submit">保存</button>
            </form>
          ) : (
            <h1>
              <button
                className="title-edit"
                onClick={() => {
                  setTitle(n.title);
                  setEditingTitle(true);
                }}
              >
                {n.title}
              </button>
            </h1>
          )}
          <div className="inline">
            <Status n={n} />
            {n.priority && (
              <Badge tone={n.priority === 'P0' ? 'danger' : 'warm'}>{n.priority}</Badge>
            )}
            {n.blocked && <Badge tone="danger">阻塞：{n.blockedReason}</Badge>}
            <span className="meta">最后活动 {date(n.lastActivityAt)}</span>
          </div>
        </div>
        <details className="detail-menu">
          <summary aria-label="更多操作">⋯</summary>
          <button
            className="text"
            onClick={() => navigator.clipboard.writeText(window.location.href)}
          >
            复制链接
          </button>
        </details>
      </div>
      {n.blocked && (
        <div className="warning" role="status">
          已阻塞：{n.blockedReason || '未填写原因'}{blockedEvent && <> · <Name id={blockedEvent.payload.actor} /> 标记于 {date(blockedEvent.createdAt)}</>}
        </div>
      )}
      {kind === 'topic' ? (
        <div className="detail-layout">
          <div>
            <TopicBody node={n} tab={tab} setTab={setTab} />
            <Panel title="评论">
              <CommentStream detail={d} />
            </Panel>
          </div>
          <div>
            <Panel title="基本信息">
              <Fields n={n} update={update} />
            </Panel>
          </div>
        </div>
      ) : (
        <div className="detail-layout">
          <div>
            <Panel
              title="描述"
              aside={
                <button
                  className="text"
                  onClick={() => {
                    const description = prompt('编辑描述', n.description || '');
                    if (description !== null) update({ description });
                  }}
                >
                  编辑
                </button>
              }
            >
              <p className="prose">
                {n.description || (
                  <button
                    className="text"
                    onClick={() => {
                      const description = prompt('添加描述');
                      if (description) update({ description });
                    }}
                  >
                    添加描述
                  </button>
                )}
              </p>
            </Panel>
            {kind === 'idea' && (
              <>
                <Panel
                  title="结论"
                  aside={
                    <button
                      className="text"
                      onClick={() => {
                        const conclusion = prompt('填写结论', n.conclusion || '');
                        if (conclusion) update({ conclusion, status: '已有结论' });
                      }}
                    >
                      编辑结论
                    </button>
                  }
                >
                  <p>{n.conclusion || '讨论后在这里记录结论，保存会生成决策。'}</p>
                  {d.sourceNodes.length ? (
                    <div>
                      已转为{' '}
                      {d.sourceNodes.map((source: Row) => (
                        <Link key={source.id} to={`/requirement/${source.id}`}>
                          需求「{source.title}」
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <button
                      className="secondary"
                      onClick={async () => {
                        const title = prompt('新需求标题');
                        if (title)
                          await a.mutateAsync({
                            path: `/api/ideas/${id}/convert`,
                            data: { title },
                          });
                      }}
                    >
                      转成需求
                    </button>
                  )}
                </Panel>
              </>
            )}
            {kind === 'requirement' && (
              <>
                <Panel title="任务" aside={<span className="meta">{d.tasks.length} 项</span>}>
                  {['待上线', '灰度中', '已完成'].includes(n.status) && d.unfinishedTasks > 0 && (
                    <div className="warning">还有 {d.unfinishedTasks} 个任务未完成</div>
                  )}
                  <Quick kind="task" extra={{ requirementId: id }} />
                  <Rows items={d.tasks} />
                  <AttachTask requirementId={id} />
                </Panel>
                <Panel title="决策摘要">
                  <CommentsBrief
                    items={d.comments.filter((c: Row) => c.decision && !c.supersededBy)}
                  />
                </Panel>
              </>
            )}
            <Panel title="关联">
              <Rows items={kind === 'idea' ? d.related : [...d.related, ...d.sourceNodes]} />
              {d.related.map((r: Row) => (
                <button
                  className="text"
                  key={r.id}
                  onClick={() =>
                    a.mutate({
                      path: '/api/links',
                      data: { leftId: n.id, rightId: r.id, active: false },
                    })
                  }
                >
                  解除与 {r.title} 的关联
                </button>
              ))}
              <Related node={n} />
            </Panel>
            <Panel title="评论流">
              <CommentStream detail={d} />
            </Panel>
          </div>
          <div>
            <Panel title="基本信息">
              <Fields n={n} update={update} />
              <TagPicker n={n} refs={d.tags} />
            </Panel>
            <Panel title="时间与历史">
              <div className="facts">
                <span>创建时间</span>
                <b>{date(n.createdAt)}</b>
                <span>计划开始</span>
                <b>{n.planStart || '—'}</b>
                <span>{kind === 'task' ? '计划完成' : '预计上线'}</span>
                <b>{n.planEnd || '—'}</b>
                <span>实际开始</span>
                <b>{date(n.actualStart)}</b>
                <span>实际完成</span>
                <b>{date(n.actualEnd)}</b>
                <span>延期次数</span>
                <b>{n.delayCount}</b>
              </div>
              {kind === 'requirement' && (
                <button
                  className="text"
                  onClick={() => {
                    const planStart = prompt('计划开始（YYYY-MM-DD，留空清除）', n.planStart || '');
                    if (planStart !== null) {
                      const reason = prompt('变更原因（选填）') || undefined;
                      update({ planStart: planStart || null, reason });
                    }
                  }}
                >
                  修改计划开始
                </button>
              )}
              <button
                className="text"
                onClick={() => {
                  const planEnd = prompt('计划日期（YYYY-MM-DD，留空清除）', n.planEnd || '');
                  if (planEnd !== null) {
                    const reason = prompt('变更原因（选填）') || undefined;
                    update({ planEnd: planEnd || null, reason });
                  }
                }}
              >
                修改计划日期
              </button>
              <History id={id} />
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
