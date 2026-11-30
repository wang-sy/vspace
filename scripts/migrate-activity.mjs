#!/usr/bin/env node
// Explicit target, verified backup, and verified-event-only backfill; never runs on startup.
import { backup, DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
const args = process.argv.slice(2);
function option(name) { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; }
const input = option('--db');
if (!input) throw new Error('Provide --db PATH');
const target = realpathSync(input);
const team = new URL('../data/vspace.sqlite', import.meta.url);
if (existsSync(team) && target === realpathSync(team) && !args.includes('--allow-team')) throw new Error('Formal database requires --allow-team by the single writer');
const dry = args.includes('--dry-run');
const backupPath = option('--backup');
if (!dry && (!backupPath || backupPath.startsWith('--'))) throw new Error('Provide a new --backup PATH before applying');
const planPath = option('--plan');
const plan = planPath ? readFileSync(planPath, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : [];
const report = { target, dryRun: dry, backup: null, integrity: null, missingColumns: [], missingTable: false, missingEvidenceTable: false, planRows: plan.length, skippedNotReady: 0, skippedInvalid: 0, eligible: 0, applied: 0, missingRequirement: 0 };
function validEventTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
const db = new DatabaseSync(target, {readOnly: dry});
try {
  const columns = new Set(db.prepare('PRAGMA table_info("Requirement")').all().map(x => x.name));
  const additions = [['last_evidenced_at', 'DATETIME'], ['last_evidenced_status', 'TEXT'], ['business_activity_at', 'DATETIME']];
  report.missingColumns = additions.filter(([name]) => !columns.has(name)).map(([name]) => name);
  report.missingTable = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='requirement_status_history'").get();
  report.missingEvidenceTable = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='requirement_activity_evidence'").get();
  const eligible = [];
  for (const row of plan) {
    if (row.ready !== true) { report.skippedNotReady++; continue; }
    // A date alone, an inferred candidate, or an unverified source is never enough.
    const timestamp = row.event_time;
    if (row.verified !== true || typeof row.req_id !== 'string' || !row.req_id.trim() || typeof row.source_id !== 'string' || !row.source_id.trim() || !validEventTime(timestamp) || (row.status != null && !['backlog','planned','in_progress','reviewing','ready','rolling_out','done','paused','cancelled'].includes(row.status))) { report.skippedInvalid++; continue; }
    if (!db.prepare('SELECT id FROM "Requirement" WHERE id=?').get(row.req_id)) { report.missingRequirement++; continue; }
    if (row.task_id != null && (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Task'").get() || !db.prepare('SELECT 1 FROM "Task" WHERE id=? AND requirementId=?').get(row.task_id,row.req_id))) { report.skippedInvalid++; continue; }
    eligible.push(row); report.eligible++;
  }
  if (dry) console.log(JSON.stringify(report));
  else {
    const backupFile = resolve(backupPath);
    if (existsSync(backupFile) || backupFile === target) throw new Error('Backup path must be new and distinct from target');
    await backup(db, backupFile);
    const check = new DatabaseSync(backupFile, {readOnly:true});
    try { report.integrity = check.prepare('PRAGMA integrity_check').get().integrity_check; } finally { check.close(); }
    if (report.integrity !== 'ok') throw new Error('Backup integrity_check failed');
    report.backup = backupFile;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [name, type] of additions) if (!columns.has(name)) db.exec(`ALTER TABLE "Requirement" ADD COLUMN "${name}" ${type}`);
      db.exec(`CREATE TABLE IF NOT EXISTS requirement_status_history (
        req_id TEXT NOT NULL, status TEXT NOT NULL, at DATETIME NOT NULL,
        source_key TEXT NOT NULL, actor_kind TEXT NOT NULL CHECK(actor_kind IN ('manual','import')), note TEXT,
        PRIMARY KEY (req_id, status, at, source_key, actor_kind), FOREIGN KEY (req_id) REFERENCES "Requirement"(id)
      ); CREATE INDEX IF NOT EXISTS requirement_status_history_req_at ON requirement_status_history(req_id, at);
      CREATE TABLE IF NOT EXISTS requirement_activity_evidence (req_id TEXT NOT NULL, event_at DATETIME NOT NULL, source_key TEXT NOT NULL, PRIMARY KEY(req_id, event_at, source_key), FOREIGN KEY(req_id) REFERENCES "Requirement"(id));
      CREATE INDEX IF NOT EXISTS requirement_activity_evidence_req_at ON requirement_activity_evidence(req_id, event_at);
      CREATE TABLE IF NOT EXISTS task_activity_evidence (task_id TEXT NOT NULL, event_at DATETIME NOT NULL, source_key TEXT NOT NULL, kind TEXT, source_path TEXT, source_field TEXT, tz_basis TEXT, precision TEXT, PRIMARY KEY(task_id,event_at,source_key));
      CREATE INDEX IF NOT EXISTS task_activity_evidence_task_at ON task_activity_evidence(task_id,event_at);`);
      const evidenceColumns = new Set(db.prepare('PRAGMA table_info(requirement_activity_evidence)').all().map(x => x.name));
      for (const name of ['kind','source_path','source_field','tz_basis','precision','minute_evidence','verified_by','chat_id','association']) if (!evidenceColumns.has(name)) db.exec(`ALTER TABLE requirement_activity_evidence ADD COLUMN ${name} TEXT`);
      const taskEvidenceColumns = new Set(db.prepare('PRAGMA table_info(task_activity_evidence)').all().map(x => x.name));
      for (const name of ['minute_evidence','verified_by','chat_id','association']) if (!taskEvidenceColumns.has(name)) db.exec(`ALTER TABLE task_activity_evidence ADD COLUMN ${name} TEXT`);
      for (const row of eligible) {
        const event = new Date(row.event_time).toISOString();
        const normalize = v => v == null ? null : new Date(typeof v === 'bigint' ? Number(v) : v).toISOString();
        const minute = row.minute_evidence && validEventTime(row.minute_evidence.event_time) ? new Date(row.minute_evidence.event_time).toISOString() : null;
        const extra = [row.minute_evidence ? JSON.stringify(row.minute_evidence) : null,row.verified_by ?? null,row.chat_id ?? null,row.association ?? null];
        if (minute && row.precision === 'ms' && row.kind === 'feishu_msg') {
          db.prepare("DELETE FROM requirement_activity_evidence WHERE req_id=? AND source_key=? AND event_at=? AND precision='minute'").run(row.req_id,row.source_id,minute);
          if (row.task_id) db.prepare("DELETE FROM task_activity_evidence WHERE task_id=? AND source_key=? AND event_at=? AND precision='minute'").run(row.task_id,row.source_id,minute);
        }
        db.prepare('INSERT INTO requirement_activity_evidence (req_id,event_at,source_key,kind,source_path,source_field,tz_basis,precision,minute_evidence,verified_by,chat_id,association) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(req_id,event_at,source_key) DO UPDATE SET kind=excluded.kind,source_path=excluded.source_path,source_field=excluded.source_field,tz_basis=excluded.tz_basis,precision=excluded.precision,minute_evidence=excluded.minute_evidence,verified_by=excluded.verified_by,chat_id=excluded.chat_id,association=excluded.association').run(row.req_id,event,row.source_id,row.kind ?? null,row.source_path ?? null,row.source_field ?? null,row.tz_basis ?? null,row.precision ?? null,...extra);
        if (row.task_id) db.prepare('INSERT INTO task_activity_evidence (task_id,event_at,source_key,kind,source_path,source_field,tz_basis,precision,minute_evidence,verified_by,chat_id,association) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(task_id,event_at,source_key) DO UPDATE SET kind=excluded.kind,source_path=excluded.source_path,source_field=excluded.source_field,tz_basis=excluded.tz_basis,precision=excluded.precision,minute_evidence=excluded.minute_evidence,verified_by=excluded.verified_by,chat_id=excluded.chat_id,association=excluded.association').run(row.task_id,event,row.source_id,row.kind ?? null,row.source_path ?? null,row.source_field ?? null,row.tz_basis ?? null,row.precision ?? null,...extra);
        const evidence = db.prepare('SELECT event_at FROM requirement_activity_evidence WHERE req_id=?').all(row.req_id).map(x => normalize(x.event_at)).filter(Boolean).sort().at(-1);
        const hasComments = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Comment'").get();
        const hasTasks = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Task'").get();
        const scope = hasTasks ? "(nodeType='requirement' AND nodeId=?) OR (nodeType='task' AND nodeId IN (SELECT id FROM \"Task\" WHERE requirementId=?))" : "nodeType='requirement' AND nodeId=?";
        const comments = hasComments ? db.prepare(`SELECT createdAt,editedAt,clientName FROM "Comment" WHERE (${scope}) AND via='web' AND (actorId IS NOT NULL OR authorId IS NOT NULL) AND retracted=0`).all(...(hasTasks ? [row.req_id,row.req_id] : [row.req_id])) : [];
        const manual = comments.filter(c => !/history-intake|历史导入|writer|import|cleanup/i.test(c.clientName ?? '')).flatMap(c => [normalize(c.createdAt),normalize(c.editedAt)]);
        const activity = [...manual,evidence].filter(Boolean).sort().at(-1);
        db.prepare('UPDATE "Requirement" SET last_evidenced_at=?, business_activity_at=? WHERE id=?').run(evidence,activity,row.req_id);
        if (row.status) {
          db.prepare("INSERT OR IGNORE INTO requirement_status_history (req_id,status,at,source_key,actor_kind,note) VALUES (?,?,?,?,'import',NULL)").run(row.req_id,row.status,event,row.source_id);
        }
        const status = db.prepare('SELECT status FROM requirement_status_history WHERE req_id=? AND at=? ORDER BY source_key LIMIT 1').get(row.req_id,evidence);
        db.prepare('UPDATE "Requirement" SET last_evidenced_status=? WHERE id=?').run(status?.status ?? null,row.req_id);
        report.applied++;
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    console.log(JSON.stringify(report));
  }
} finally { db.close(); }
