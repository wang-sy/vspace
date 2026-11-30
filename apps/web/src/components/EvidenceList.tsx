import type { ReactNode } from 'react';
import { activityGroup, verifiedActivity } from './activity-logic.ts';
import { PaginatedList } from './Pagination.tsx';

export function evidenceGroups<T extends {id:string; status:string; businessActivityAt?:string|null; topic?:{id:string;name:string}|null}>(items:T[]) {
  const known:T[] = [], groups = new Map<string,{topic:string;status:string;items:T[]}>();
  for (const item of items) {
    if (activityGroup(item.businessActivityAt) !== '时间待核实') { known.push(item); continue; }
    const key = JSON.stringify([item.topic?.id ?? '', item.status]);
    const group = groups.get(key) ?? {topic:item.topic?.name ?? '未归类',status:item.status,items:[]};
    group.items.push(item); groups.set(key,group);
  }
  return {known, groups:[...groups.entries()].sort((a,b) => a[1].topic.localeCompare(b[1].topic) || a[1].status.localeCompare(b[1].status))};
}
export function toggleEvidenceGroup(previous:URLSearchParams, openKey:string, key:string) {
  const next = new URLSearchParams(previous); const values = next.getAll(openKey);
  next.delete(openKey);
  for (const value of values.includes(key) ? values.filter(v => v !== key) : [...values,key]) next.append(openKey,value);
  return next;
}
export function EvidenceList<T extends {id:string; status:string; businessActivityAt?:string|null; manualActivityAt?:string|null; lastEvidencedAt?:string|null; topic?:{id:string;name:string}|null}>({items,pageSize,label,pageParam,render}:{items:T[];pageSize:number;label:string;pageParam:string;render:(item:T)=>ReactNode;statusLabels:Record<string,string>}) {
  return <PaginatedList items={items} label={label} pageParam={pageParam} pageSize={pageSize} render={render} groupBy={item => activityGroup(verifiedActivity(item)) === '时间待核实' ? '暂无可核实时间' : activityGroup(verifiedActivity(item))}/>;
}
