import { describe, expect, it } from 'vitest';
import { evidenceGroups, toggleEvidenceGroup } from '../src/components/EvidenceList.tsx';
import { pageBounds } from '../src/components/Pagination.tsx';
describe('evidence list', () => {
  it('separates known items and groups missing time by topic and status', () => {
    const items = [{id:'a',status:'done',topic:{id:'t',name:'Topic'}},{id:'b',status:'done',topic:{id:'t',name:'Topic'}},{id:'c',status:'planned',topic:{id:'t',name:'Topic'}},{id:'d',status:'done',businessActivityAt:'2026-11-01T00:00:00Z',topic:{id:'t',name:'Topic'}}];
    const result=evidenceGroups(items);
    expect(result.known.map(x=>x.id)).toEqual(['d']);
    expect(result.groups.map(([,g])=>g.items.length)).toEqual([2,1]);
  });
  it('groups ordinary tasks by their own topic and status without duplicating pages', () => {
    const tasks = Array.from({length:43},(_,i)=>({id:`task-${i}`,status:i<22?'in_progress':'done',topic:{id:'topic-a',name:'A'}}));
    const {known,groups}=evidenceGroups(tasks);
    expect(known).toHaveLength(0); expect(groups.map(([,g])=>g.items.length)).toEqual([21,22]);
    expect(new Set(groups.flatMap(([,g])=>g.items.map(t=>t.id))).size).toBe(43);
  });
  it('encodes expansion and independent pages in history entries and recovers them on back', () => {
    const before=new URLSearchParams('reqPage=2');
    const expanded=toggleEvidenceGroup(before,'open','topic/status');
    const page2=new URLSearchParams(expanded); page2.set('groupPage','2');
    const closed=toggleEvidenceGroup(page2,'open','topic/status');
    const history=[before.toString(),expanded.toString(),page2.toString(),closed.toString()];
    const back=new URLSearchParams(history[2]);
    expect(back.getAll('open')).toEqual(['topic/status']); expect(back.get('groupPage')).toBe('2');
    expect(new URLSearchParams(history[3]).getAll('open')).toEqual([]);
  });
  it('covers each large group exactly once across pages', () => {
    const items=Array.from({length:1001},(_,i)=>({id:String(i)}));
    const ids=[]; for(let page=1;page<=Math.ceil(items.length/10);page++) { const {offset}=pageBounds(items.length,10,page); ids.push(...items.slice(offset,offset+10).map(x=>x.id)); }
    expect(ids).toHaveLength(items.length); expect(new Set(ids).size).toBe(items.length);
  });
});

it('renders undated rows directly without topic or status count headers', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { MemoryRouter } = await import('react-router-dom');
  const { EvidenceList } = await import('../src/components/EvidenceList.tsx');
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(EvidenceList, {
    items: [{id:'1',status:'done',topic:{id:'a',name:'Topic'}}], pageSize:10, label:'需求', pageParam:'page', statusLabels:{done:'已完成'}, render: item => createElement('span', null, item.id),
  })));
  expect(html).toContain('暂无可核实时间');
  expect(html).not.toContain('Topic · 已完成');
  expect(html).not.toContain('时间待核实');
});
