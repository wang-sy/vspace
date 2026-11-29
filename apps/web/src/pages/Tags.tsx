import { useState } from 'react';

import type { Row } from '../components/shared';
import { useData, useAction, Name, Rows, Panel, PageTitle, TagHistory } from '../components/shared';

export function Tags() {
  const { data } = useData('/api/tags');
  const tags = (data as Row[]) || [];
  const a = useAction();
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const query = selected.map((id) => 'tag=' + encodeURIComponent(id)).join('&');
  const result = useData('/api/by-tags?' + query, selected.length > 0);
  return (
    <>
      <PageTitle title="标签" subtitle="跨方向组织信息，让团队共用同一套语言" />
      <div className="grid two">
        <Panel title="标签管理">
          <form
            className="quick"
            onSubmit={async (e) => {
              e.preventDefault();
              if (name) {
                await a.mutateAsync({ path: '/api/tags', data: { name } });
                setName('');
              }
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="新建标签名称"
            />
            <button>新建</button>
          </form>
          {tags.filter((t) => t.name.includes(name) && name).length > 0 && (
            <p className="meta">
              相近标签：
              {tags
                .filter((t) => t.name.includes(name))
                .map((t) => t.name)
                .join('、')}
            </p>
          )}
          {tags.map((t) => (
            <div className="tag-row" key={t.id}>
              <div>
                <b>{t.name}</b>{' '}
                <span className="meta">
                  {t.usageCount} 次使用 · <Name id={t.createdBy} /> {t.archived ? '· 已归档' : ''}
                </span>
                <div className="meta">{t.description || '暂无说明'}</div>
              </div>
              <div className="comment-actions">
                <button
                  onClick={() => {
                    const name = prompt('标签名称', t.name);
                    if (name)
                      a.mutate({ path: `/api/tags/${t.id}`, method: 'PATCH', data: { name } });
                  }}
                >
                  改名
                </button>
                <button
                  onClick={() => {
                    const description = prompt('标签说明', t.description || '');
                    if (description !== null)
                      a.mutate({
                        path: `/api/tags/${t.id}`,
                        method: 'PATCH',
                        data: { description },
                      });
                  }}
                >
                  说明
                </button>
                <button
                  onClick={() =>
                    a.mutate({
                      path: `/api/tags/${t.id}`,
                      method: 'PATCH',
                      data: { archived: !t.archived },
                    })
                  }
                >
                  {t.archived ? '恢复' : '归档'}
                </button>
                <button
                  onClick={() => {
                    const target = prompt('输入合并目标标签名称');
                    const dest = tags.find((x) => x.name === target);
                    if (dest)
                      a.mutate({ path: `/api/tags/${t.id}/merge`, data: { intoId: dest.id } });
                    else if (target) alert('未找到目标标签');
                  }}
                >
                  合并
                </button>
                <TagHistory id={t.id} />
              </div>
            </div>
          ))}
        </Panel>
        <Panel title="标签视图">
          <p className="meta">选择一个或多个标签，查看同时匹配的内容</p>
          <div>
            {tags.map((t) => (
              <button
                key={t.id}
                className={'chip ' + (selected.includes(t.id) ? 'selected' : '')}
                onClick={() =>
                  setSelected(
                    selected.includes(t.id)
                      ? selected.filter((x) => x !== t.id)
                      : [...selected, t.id],
                  )
                }
              >
                {t.name}
              </button>
            ))}
          </div>
          {selected.length ? (
            <Rows items={(result.data as Row[]) || []} />
          ) : (
            <p className="empty">请选择标签</p>
          )}
        </Panel>
      </div>
    </>
  );
}
