import { Prisma } from '@prisma/client';
import type { Tx } from '../db.ts';
import { isRestrictedClient } from './context.ts';

export type BusinessActivity = { businessActivityAt: string | null; manualActivityAt: string | null; lastEvidencedAt: string | null; firstEvidencedAt?: string | null; lastEvidenceKind?: string | null; activityDates?: string[] };
export const activityRowSelect = { id: true, createdAt: true, createdVia: true } as const;
type ActivityRow = { id: string; createdAt: Date; createdVia: string };
type ActivityKind = 'requirement' | 'task';

type DayIndex = Map<string, Set<string>>;
type RecordActivity = (id: string, at: string) => void;

function addDay(index: DayIndex, id: string, day: string) {
  const days = index.get(id);
  if (days) days.add(day);
  else index.set(id, new Set([day]));
}


const asIso = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

function latest(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a || !b) return a || b || null;
  return a > b ? a : b;
}

export function compareActivity(a: { id: string; businessActivityAt?: string | null }, b: { id: string; businessActivityAt?: string | null }) {
  return (b.businessActivityAt ?? '').localeCompare(a.businessActivityAt ?? '') || a.id.localeCompare(b.id);
}

export function activityPageIds(dates: ReadonlyMap<string, BusinessActivity>, offset: number, limit: number) {
  return Array.from(dates, ([id, activity]) => ({ id, businessActivityAt: activity.businessActivityAt }))
    .sort(compareActivity).slice(offset, offset + limit).map(row => row.id);
}

// Also fits SQLite installations built with a 999-variable limit.
const batchSize = 800;

async function manualDates(tx: Tx, nodeType: ActivityKind, ids: string[], record?: RecordActivity) {
  const result = new Map<string, string>();
  for (let start = 0; start < ids.length; start += batchSize) {
    const comments = await tx.comment.findMany({
      where: {
        nodeType, nodeId: { in: ids.slice(start, start + batchSize) }, retracted: false, via: 'web',
        OR: [{ actorId: { not: '' } }, { authorId: { not: '' } }],
      },
      select: { nodeId: true, clientName: true, createdAt: true, editedAt: true },
    });
    for (const comment of comments) {
      if (isRestrictedClient(comment.clientName)) continue;
      const created = asIso(comment.createdAt);
      const edited = asIso(comment.editedAt);
      if (created) record?.(comment.nodeId, created);
      if (edited) record?.(comment.nodeId, edited);
      const at = latest(created, edited);
      if (at) result.set(comment.nodeId, latest(result.get(comment.nodeId), at)!);
    }
  }
  return result;
}

async function evidenceDates(tx: Tx, kind: ActivityKind, ids: string[], record?: RecordActivity) {
  const result = new Map<string, { first: string; last: string; kind: string | null }>();
  if (!ids.length) return result;
  // These optional tables are installed separately from the Prisma schema.
  const table = kind === 'requirement' ? 'requirement_activity_evidence' : 'task_activity_evidence';
  const present = process.env.DB_PROVIDER === 'postgresql'
    ? await tx.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ANY(current_schemas(false)) AND table_name = ${table}`
    : await tx.$queryRaw<{ name: string }[]>`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}`;
  if (!present.length) return result;
  const columns = process.env.DB_PROVIDER === 'postgresql'
    ? await tx.$queryRaw<{ name: string }[]>`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ANY(current_schemas(false)) AND table_name = ${table}`
    : kind === 'requirement' ? await tx.$queryRaw<{ name: string }[]>`PRAGMA table_info(requirement_activity_evidence)` : await tx.$queryRaw<{ name: string }[]>`PRAGMA table_info(task_activity_evidence)`;
  const kindColumn = columns.some(column => column.name === 'kind') ? Prisma.sql`kind` : Prisma.sql`NULL AS kind`;
  const source = kind === 'requirement'
    ? Prisma.sql`SELECT req_id AS node_id, event_at, ${kindColumn} FROM requirement_activity_evidence WHERE req_id IN`
    : Prisma.sql`SELECT task_id AS node_id, event_at, ${kindColumn} FROM task_activity_evidence WHERE task_id IN`;
  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    const query = Prisma.sql`${source} (${Prisma.join(batch)})`;
    const rows = await tx.$queryRaw<{ node_id: string; event_at: Date | string; kind: string | null }[]>(query);
    for (const row of rows) {
      const at = asIso(row.event_at);
      if (!at) continue;
      record?.(row.node_id, at);
      const prev = result.get(row.node_id);
      result.set(row.node_id, {
        first: prev && prev.first < at ? prev.first : at,
        last: prev && prev.last > at ? prev.last : at,
        kind: prev && prev.last > at ? prev.kind : row.kind,
      });
    }
  }
  return result;
}

function forRows(rows: ActivityRow[], manual: Map<string, string>, evidence: Map<string, { first: string; last: string; kind: string | null }>, days?: DayIndex) {
  return new Map(rows.map(row => {
    const manualActivityAt = manual.get(row.id) ?? null;
    const ev = evidence.get(row.id);
    const lastEvidencedAt = ev?.last ?? null;
    const fallback = row.createdVia === 'web' ? asIso(row.createdAt) : null;
    const activityDates = days?.get(row.id);
    return [row.id, { ...(activityDates && { activityDates: [...activityDates].sort() }), businessActivityAt: latest(manualActivityAt, lastEvidencedAt) ?? fallback, manualActivityAt, lastEvidencedAt, firstEvidencedAt: ev?.first ?? null, lastEvidenceKind: ev?.kind ?? null }];
  }));
}

export async function businessActivities(tx: Tx, requirements: ActivityRow[], tasks: ActivityRow[], dayFormatter?: Intl.DateTimeFormat) {
  // The Gantt view can pan back to an intermediate event. Return distinct local
  // dates only. List/search calls continue to receive just their summary fields.
  const requirementDays: DayIndex = new Map();
  const taskDays: DayIndex = new Map();
  const collect = (index: DayIndex): RecordActivity | undefined => dayFormatter
    ? (id, at) => addDay(index, id, dayFormatter.format(new Date(at)))
    : undefined;
  const reqIds = requirements.map(row => row.id);
  const taskIds = tasks.map(row => row.id);
  const [children, reqManual, reqEvidence, taskEvidence] = await Promise.all([
    reqIds.length ? tx.task.findMany({ where: { requirementId: { in: reqIds } }, select: { id: true, requirementId: true } }) : [],
    manualDates(tx, 'requirement', reqIds, collect(requirementDays)),
    evidenceDates(tx, 'requirement', reqIds, collect(requirementDays)),
    evidenceDates(tx, 'task', taskIds, collect(taskDays)),
  ]);
  // A manual follow-up on a child counts for both the task and its requirement.
  const taskManual = await manualDates(tx, 'task', [...new Set([...taskIds, ...children.map(row => row.id)])], collect(taskDays));
  for (const child of children) {
    if (dayFormatter && child.requirementId) {
      for (const day of taskDays.get(child.id) ?? []) addDay(requirementDays, child.requirementId, day);
    }
    const at = taskManual.get(child.id);
    if (child.requirementId && at) reqManual.set(child.requirementId, latest(reqManual.get(child.requirementId), at)!);
  }
  return { requirements: forRows(requirements, reqManual, reqEvidence, requirementDays), tasks: forRows(tasks, taskManual, taskEvidence, taskDays) };
}

export async function requirementActivities(tx: Tx, rows: ActivityRow[]) {
  return (await businessActivities(tx, rows, [])).requirements;
}

export async function taskActivities(tx: Tx, rows: ActivityRow[]) {
  return (await businessActivities(tx, [], rows)).tasks;
}
