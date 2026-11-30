#!/usr/bin/env python3
"""Associate replies only when a linked source is the explicit thread root."""
import argparse, json, glob, re, collections
from datetime import datetime,timezone,timedelta
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--intake-dir', required=True, help='Batch directory containing writer/, staging/ and raw inputs')
parser.add_argument('--baseline', type=Path, help='Input JSONL; defaults to writer/plans/activity-evidence-3-baseline.jsonl in the batch')
parser.add_argument('--responses-dir', action='append', type=Path, default=[],
                    help='Directory containing extra JSON responses; repeat for multiple sources')
args = parser.parse_args()
base = args.intake_dir
plans = base + '/writer/plans/'
rows=[json.loads(l) for l in open(args.baseline or plans+'activity-evidence-3-baseline.jsonl')]
links=collections.defaultdict(list)
for r in rows:
 if r['kind']=='feishu_msg':links[r['source_id']].append(r)
messages=[]
def walk(o,path,loc):
 if isinstance(o,dict):
  if isinstance(o.get('message_id'),str) and o.get('thread_id') and o.get('chat_id') and o.get('create_time'):
   messages.append((path,loc,o))
  for k,v in o.items():walk(v,path,loc+'.'+k)
 elif isinstance(o,list):
  for i,v in enumerate(o):walk(v,path,f'{loc}[{i}]')
paths=[]
for sub in ('raw','raw2','raw-work','staging'):
 for path in glob.iglob(f'{base}/{sub}/**/*.json',recursive=True):
  if sub=='staging' and '/raw' not in path and '/drain/' not in path:continue
  paths.append(path)
for folder in args.responses_dir:
 paths.extend(glob.iglob(f'{folder}/*.json'))
for path in paths:
 try:
  with open(path) as f:walk(json.load(f),path,'$')
 except (OSError,ValueError,RecursionError,UnicodeDecodeError):pass
roots=collections.defaultdict(set)
for path,loc,m in messages:
 if str(m.get('thread_message_position'))=='-1' and m['message_id'] in links:
  roots[(m['chat_id'],m['thread_id'])].add(m['message_id'])
bykey={(r['req_id'],r.get('task_id'),r['kind'],r['source_id']) for r in rows}; added=0
for path,loc,m in messages:
 rootids=roots.get((m['chat_id'],m['thread_id']),set())
 if len(rootids)!=1 or str(m.get('thread_message_position'))=='-1':continue
 root=next(iter(rootids));sid=m['message_id'];s=str(m['create_time'])
 if not re.fullmatch(r'\d{4}-\d\d-\d\d \d\d:\d\d',s):continue
 try:iso=datetime.strptime(s,'%Y-%m-%d %H:%M').replace(tzinfo=timezone(timedelta(hours=8))).astimezone(timezone.utc).isoformat()
 except ValueError:continue
 for parent in links[root]:
  key=(parent['req_id'],parent.get('task_id'),'feishu_msg',sid)
  if key in bykey:continue
  bykey.add(key);rows.append(dict(req_id=parent['req_id'],task_id=parent.get('task_id'),kind='feishu_msg',source_id=sid,event_time=iso,source_path=path,source_field=loc+'.create_time',association=f"thread:{m['thread_id']} root:{root} chat:{m['chat_id']} root_association:{parent['association']}",precision='minute',tz_basis='lark-cli v1.0.94 f065bf5b Local=Asia/Shanghai',chat_id=m['chat_id'],ready=True,verified=True,status=None));added+=1
with open(plans+'activity-evidence-4-expanded.jsonl','w') as f:
 for r in rows:f.write(json.dumps(r,ensure_ascii=False)+'\n')
print(json.dumps({'thread_roots':len(roots),'added_events':added,'rows':len(rows)}))
