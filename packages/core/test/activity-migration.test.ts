import { afterAll, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
const dir = mkdtempSync(join(tmpdir(), 'activity-migration-'));
afterAll(() => rmSync(dir, {recursive:true, force:true}));
const script = join(dir, 'scripts/migrate-activity.mjs');
mkdirSync(join(dir, 'scripts'));
copyFileSync(resolve('scripts/migrate-activity.mjs'), script);
it('dry-run is read only, skips unready and invalid rows, and migration is repeatable', () => {
  const path = join(dir,'db.sqlite'), plan = join(dir,'plan.jsonl');
  const db = new DatabaseSync(path); db.exec('CREATE TABLE "Requirement" (id TEXT PRIMARY KEY); INSERT INTO "Requirement" VALUES (\'r\'); CREATE TABLE "Task" (id TEXT PRIMARY KEY, requirementId TEXT); INSERT INTO "Task" VALUES (\'t\',\'r\')'); db.close();
  writeFileSync(plan, [
    {ready:false, req_id:'r', previous_candidate_businessActivityAt:'2030-01-01'},
    {ready:true, verified:true, req_id:'r', source_id:'m1', event_time:'2030-01-01'},
    {ready:true, verified:true, req_id:'r', task_id:'t', source_id:'m2', event_time:'2026-01-02T03:04:05Z', kind:'feishu_msg',precision:'minute',tz_basis:'example'},
  ].map(x=>JSON.stringify(x)).join('\n'));
  const run = (...args:string[]) => JSON.parse(execFileSync(process.execPath,[script,'--db',path,'--plan',plan,...args],{encoding:'utf8'}));
  const hash = () => createHash('sha256').update(readFileSync(path)).digest('hex');
  const before = hash(); const dry = run('--dry-run'); expect(hash()).toBe(before);
  expect([dry.skippedNotReady,dry.skippedInvalid,dry.eligible]).toEqual([1,1,1]);
  expect(run('--backup',join(dir,'before.sqlite')).integrity).toBe('ok');
  const second = run('--backup',join(dir,'before2.sqlite')); expect(second.missingColumns).toEqual([]); expect(second.missingEvidenceTable).toBe(false);
  const read = new DatabaseSync(path,{readOnly:true});
  expect(read.prepare('SELECT count(*) n FROM requirement_activity_evidence').get()?.n).toBe(1);
  expect(read.prepare('SELECT task_id, precision, tz_basis FROM task_activity_evidence').get()).toMatchObject({task_id:'t',precision:'minute',tz_basis:'example'});
  expect(read.prepare('SELECT last_evidenced_at FROM "Requirement"').get()?.last_evidenced_at).toBe('2026-01-02T03:04:05.000Z');
  read.close();
});
it('replaces only the matching minute event with verified milliseconds and keeps its cross-check', () => {
  const path=join(dir,'upgrade.sqlite'), plan=join(dir,'upgrade.jsonl');
  const db=new DatabaseSync(path); db.exec('CREATE TABLE "Requirement" (id TEXT PRIMARY KEY); INSERT INTO "Requirement" VALUES (\'r\')'); db.close();
  const run=(name:string)=>JSON.parse(execFileSync(process.execPath,[script,'--db',path,'--plan',plan,'--backup',join(dir,name)],{encoding:'utf8'}));
  const base={ready:true,verified:true,req_id:'r',source_id:'message-1',kind:'feishu_msg',status:null};
  writeFileSync(plan,JSON.stringify({...base,event_time:'2026-01-02T03:04:00Z',precision:'minute'}));run('minute.sqlite');
  const minute={event_time:'2026-01-02T03:04:00Z',source_path:'original.json',source_field:'$.create_time'};
  writeFileSync(plan,JSON.stringify({...base,event_time:'2026-01-02T03:04:32.456Z',precision:'ms',minute_evidence:minute,verified_by:'msgid_in_original_file+minute_match',chat_id:'oc_1'}));
  run('ms.sqlite');run('ms2.sqlite');
  const read=new DatabaseSync(path,{readOnly:true});
  const events=read.prepare('SELECT event_at,precision,minute_evidence,verified_by,chat_id FROM requirement_activity_evidence').all();
  expect(events).toHaveLength(1); expect(events[0]).toMatchObject({event_at:'2026-01-02T03:04:32.456Z',precision:'ms',verified_by:'msgid_in_original_file+minute_match',chat_id:'oc_1'});
  expect(JSON.parse(String(events[0]?.minute_evidence))).toEqual(minute);read.close();
});

it('recognizes the protected team database through a symlink regardless of the working directory', () => {
  const path = join(dir, 'team.sqlite');
  new DatabaseSync(path).close();
  mkdirSync(join(dir, 'data'));
  symlinkSync(path, join(dir, 'data/vspace.sqlite'));
  expect(() => execFileSync(process.execPath, [script, '--db', path, '--dry-run'], {
    cwd: join(dir, 'scripts'), stdio: 'pipe',
  })).toThrow(/Formal database requires --allow-team/);
});
