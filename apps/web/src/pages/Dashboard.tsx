import { Link } from 'react-router-dom';

import type { Row } from '../components/shared';
import {
  useData,
  date,
  url,
  Name,
  Rows,
  Panel,
  ErrorBox,
  CommentsBrief,
} from '../components/shared';

export function Dashboard() {
  const { data: d, error } = useData('/api/dashboard');
  if (!d) return <ErrorBox error={error} />;
  const m = d.my,
    t = d.team;
  return (
    <>
      <div className="page-title">
        <div>
          <div className="eyebrow">WORKSPACE OVERVIEW</div>
          <h1>早上好，今天一起推进什么？</h1>
          <p>关注手头事项，也了解团队的最新进展。</p>
        </div>
      </div>
      <h3 className="section-title">
        我的工作 <span>YOUR WORK</span>
      </h3>
      <div className="grid two">
        <Panel title="等我验收">
          <Rows items={m.awaitingReview} />
        </Panel>
        <Panel title="我在做的">
          <Rows items={m.doing} />
        </Panel>
        <Panel title="我被卡住的">
          <Rows items={m.blocked} />
        </Panel>
        <Panel title="和我有关的新评论">
          <CommentsBrief items={m.comments} />
        </Panel>
      </div>
      <h3 className="section-title">
        团队动态 <span>TEAM ACTIVITY</span>
      </h3>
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
            <p className="empty">暂无内容</p>
          )}
        </Panel>
        <Panel title="被阻塞的">
          <Rows items={t.blocked} />
        </Panel>
        <Panel title="近期要上线">
          <Rows items={t.upcoming} />
        </Panel>
        <Panel title="最近进展">
          <Rows items={t.newRequirements} />
          <CommentsBrief items={t.progress} />
        </Panel>
        <Panel title="最近决策">
          <CommentsBrief items={t.decisions} />
        </Panel>
        <Panel title="各 Topic">
          {t.topics.map((x: Row) => (
            <div className="row" key={x.topic.id}>
              <Link to={url(x.topic)}>{x.topic.title}</Link>
              <span className="meta">
                进行中 {x.inProgress} · 阻塞 {x.blocked} · {date(x.topic.lastActivityAt)}
              </span>
            </div>
          ))}
        </Panel>
      </div>
    </>
  );
}
