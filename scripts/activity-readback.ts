// Usage: pnpm exec tsx scripts/activity-readback.ts --db <vspace.sqlite>
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { activityGroup, staleLabel } from '../apps/web/src/components/activity-logic.ts';
import { evidenceGroups } from '../apps/web/src/components/EvidenceList.tsx';
import { SEARCH_REQUIREMENT_PAGE_SIZE, SEARCH_TASK_PAGE_SIZE } from '../apps/web/src/components/Pagination.tsx';
import { createDb } from '../packages/core/src/db.ts';
import { aggregate } from '../packages/core/src/domain/queries.ts';

type ActivityRows = Awaited<ReturnType<typeof aggregate>>;
type ActivityRow = ActivityRows['requirements'][number] | ActivityRows['tasks'][number];

function foldCounts(items: ActivityRow[]) {
  return evidenceGroups(items).groups.map(([key, group]) => ({
    key, topic: group.topic, status: group.status, count: group.items.length,
  }));
}

function summarize({ requirements, tasks }: ActivityRows) {
  const groups = new Map<string, number>();
  const topicCounts = new Map<string, number>();
  const attribution = { manual: 0, event: 0, original_creation: 0, unknown: 0 };
  const dates: string[] = [];
  let stale = 0;
  for (const req of requirements) {
    const group = activityGroup(req.businessActivityAt);
    groups.set(group, (groups.get(group) ?? 0) + 1);
    const topic = req.topic?.name ?? '未归类';
    topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
    if (staleLabel(req)) stale++;
    if (!req.businessActivityAt) {
      attribution.unknown++;
      continue;
    }
    dates.push(req.businessActivityAt);
    if (req.businessActivityAt === req.manualActivityAt) attribution.manual++;
    else if (req.businessActivityAt === req.lastEvidencedAt) attribution.event++;
    else attribution.original_creation++;
  }
  dates.sort();
  return {
    requirements: requirements.length,
    tasks: tasks.length,
    groups: Object.fromEntries(groups),
    groupCount: groups.size,
    attribution,
    topics: Object.fromEntries([...topicCounts].map(([topic, items]) => [
      topic, { items, pages: Math.ceil(items / SEARCH_REQUIREMENT_PAGE_SIZE) },
    ])),
    pages_req: Math.ceil(requirements.length / SEARCH_REQUIREMENT_PAGE_SIZE),
    pages_task: Math.ceil(tasks.length / SEARCH_TASK_PAGE_SIZE),
    earliest: dates[0] ?? null,
    latest: dates.at(-1) ?? null,
    unknown: attribution.unknown,
    stale,
    foldGroups: foldCounts(requirements),
    taskFoldGroups: foldCounts(tasks),
    taskEvidenced: tasks.filter(task => task.lastEvidencedAt).length,
  };
}

const { values } = parseArgs({ options: { db: { type: 'string' } } });
if (!values.db) throw new Error('Usage: pnpm exec tsx scripts/activity-readback.ts --db <vspace.sqlite>');

// Prisma does not enforce SQLite URI mode=ro. Only the native read-only connection touches the input.
const dir = await mkdtemp(join(tmpdir(), 'vspace-readback-'));
try {
  const snapshot = join(dir, 'snapshot.sqlite');
  const source = new DatabaseSync(values.db, { readOnly: true });
  try {
    await backup(source, snapshot);
  } finally {
    source.close();
  }
  const db = createDb('file:' + snapshot);
  try {
    const user = await db.user.findFirst({ select: { id: true } });
    const result = await aggregate({ db, actor: { userId: user?.id ?? '', via: 'web', clientName: null } }, { includeTasks: true });
    console.log(JSON.stringify(summarize(result), null, 2));
  } finally {
    await db.$disconnect();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
