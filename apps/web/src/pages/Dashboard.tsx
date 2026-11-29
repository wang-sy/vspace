import { Link } from 'react-router-dom';
import { SystemEvent } from '../components/SystemEvent';
import { RelativeTime } from '../components/RelativeTime';

import type { Row } from '../components/shared';
import { useData, url, Name, Rows, Panel, ErrorBox, CommentsBrief } from '../components/shared';

export function Dashboard() {
  const { data: d, error } = useData('/api/dashboard');
  if (!d) return <ErrorBox error={error} />;
  const m = d.my,
    t = d.team;
  return (
    <>
      <div className="page-title">
        <div>
          <h1>你好，今天一起推进什么？</h1>
          <p>关注手头事项，也了解团队的最新进展。</p>
        </div>
      </div>
      <h3 className="section-title">我的工作</h3>
      {!m.awaitingReview.length && !m.doing.length && !m.blocked.length && !m.comments.length ? (
        <p className="empty">目前没有与你相关的待办或新评论。</p>
      ) : (
        <div className="grid two">
          <Panel title="等我验收">
            <Rows readOnly items={m.awaitingReview} />
          </Panel>
          <Panel title="我在做的">
            <Rows readOnly items={m.doing} />
          </Panel>
          <Panel title="我被卡住的">
            <Rows readOnly items={m.blocked} />
          </Panel>
          <Panel title="和我有关的新评论">
            <CommentsBrief items={m.comments} />
          </Panel>
        </div>
      )}
      <h3 className="section-title">团队动态</h3>
      <div className="grid two">
        <Panel title="每个人在做什么">
          {t.people.length ? (
            t.people.map((p: Row) => (
              <div className="person" key={p.userId}>
                <b>
                  <Name id={p.userId} />
                </b>
                <span>
                  {p.doing.map((n: Row) => n.title).join('、') || '暂无进行中事项'}
                  {p.blocked > 0 && ` · 阻塞 ${p.blocked}`}
                </span>
              </div>
            ))
          ) : (
            <p className="empty">还没有进行中的工作。</p>
          )}
        </Panel>
        <Panel title="被阻塞的">
          <Rows readOnly items={t.blocked} />
        </Panel>
        <Panel title="近期要上线">
          <Rows readOnly items={t.upcoming} />
        </Panel>
        <Panel title="最近进展">
          {t.progress.length ? (
            t.progress.map((event: Row) => (
              <SystemEvent key={event.id} event={event} node={{ id: '' }} />
            ))
          ) : (
            <p className="empty">近期还没有状态进展。</p>
          )}
        </Panel>
        <Panel title="最近决策">
          <CommentsBrief items={t.decisions} />
        </Panel>
        <Panel title="各 Topic">
          {t.topics.map((x: Row) => (
            <div className="row" key={x.topic.id}>
              <Link to={url(x.topic)}>{x.topic.title}</Link>
              <span className="meta">
                进行中 {x.inProgress} · 阻塞 {x.blocked} · 更新于{' '}
                <RelativeTime value={x.topic.lastActivityAt} />
              </span>
            </div>
          ))}
        </Panel>
      </div>
    </>
  );
}
