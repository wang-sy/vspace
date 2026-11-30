#!/usr/bin/env python3
"""Join applied source identifiers to structured originals; no body dates or import times."""
import argparse, json, glob, re, sqlite3
from datetime import datetime, timezone, timedelta
from collections import defaultdict, Counter
from pathlib import Path
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--intake-dir', required=True, help='Batch directory containing writer/, staging/ and raw inputs')
parser.add_argument('--snapshot', required=True, type=Path, help='VSpace SQLite snapshot to read')
parser.add_argument('--responses-dir', action='append', type=Path, default=[],
                    help='Directory containing extra JSON responses; repeat for multiple sources')
args = parser.parse_args()
base = args.intake_dir
db = sqlite3.connect(args.snapshot.resolve().as_uri() + '?mode=ro', uri=True)
req={x[0] for x in db.execute('select id from Requirement')}
tasks=dict(db.execute('select id,requirementId from Task'))
links=defaultdict(set); receipts=defaultdict(set)
def target(node):
 return (tasks[node],node) if node in tasks and tasks[node] in req else (node,None) if node in req else None
def add(node,key,proof):
 dest=target(node)
 if not dest or not isinstance(key,str): return
 for mid in re.findall(r'om_[a-zA-Z0-9]+',key): links[('msg',mid)].add((*dest,proof))
 for repo,iid in re.findall(r'(?:git|harness):mr:([^:]+):(\d+)',key): links[('mr',repo,iid)].add((*dest,proof))
 for repo,iid in re.findall(r'/([^/]+)/-/merge_requests/(\d+)',key): links[('mr',repo,iid)].add((*dest,proof))
for name in ('writer/APPLIED.jsonl','staging/merge/inherited.jsonl'):
 for n,line in enumerate(open(base+'/'+name),1):
  try: o=json.loads(line)
  except ValueError: continue
  rid=o.get('target_req_id') or o.get('target_id'); proof=f'{base}/{name}:{n}'
  for k in [o.get('source_key'),*(o.get('source_keys') or [])]:
   add(rid,k,proof)
   if isinstance(k,str) and target(rid): receipts[k].add(rid)
# Explicit stored source links and importer evidence IDs, never dates.
for cid,typ,node,client,body,urls in db.execute('select id,nodeType,nodeId,clientName,body,links from Comment where retracted=0'):
 if typ not in ('task','requirement'): continue
 proof=f'{args.snapshot}:Comment:{cid}'
 add(node,urls or '',proof)
 if re.search(r'history-intake|历史导入|writer|import',client or '',re.I): add(node,body or '',proof)
# Expand reviewed clusters only when their representative has an actual writer receipt.
for p in glob.iglob(base+'/staging/**/*.jsonl',recursive=True):
 if not (re.search(r'(ready|new-req-cands)',p) or p.endswith('/merge/inherited.jsonl')): continue
 try:
  for n,line in enumerate(open(p),1):
   try:o=json.loads(line)
   except ValueError:continue
   keys=[o.get('source_key'),o.get('candidate_key'),o.get('dedupe_key')]
   ids=set().union(*(receipts.get(k,set()) for k in keys if isinstance(k,str)))
   if not ids:continue
   values=[]
   for k in ('evidence_message_ids','source_keys','evidence'):
    v=o.get(k,[])
    if isinstance(v,list):values.extend(v)
   for ref in o.get('source_refs',[]) or []:
    if isinstance(ref,dict):values.extend(ref.get('ids',[]) or [])
   for v in values:
    key=v.get('url') or v.get('source_key') if isinstance(v,dict) else v
    for node in ids:add(node,key,f'{p}:{n}')
 except (OSError,UnicodeDecodeError):pass
found={}; skipped=Counter()
def save(dest,kind,sid,iso,path,field,precision,basis):
 rid,tid,association=dest
 key=(rid,tid or '',kind,sid)
 row=dict(req_id=rid,task_id=tid,kind=kind,source_id=sid,event_time=iso,source_path=path,source_field=field,association=association,precision=precision,tz_basis=basis,ready=True,verified=True,status=None)
 old=found.get(key)
 if not old or (old['precision']=='minute' and precision=='ms'):found[key]=row
def walk(x,path,field):
 if isinstance(x,dict):
  mid=x.get('message_id');t=x.get('create_time')
  if isinstance(mid,str) and t is not None and ('msg',mid) in links:
   s=str(t); iso=None;precision=None;basis=None
   try:
    if re.fullmatch(r'\d{13}',s):
     iso=datetime.fromtimestamp(int(s)/1000,timezone.utc).isoformat();precision='ms';basis='feishu_server_epoch_ms'
    elif re.fullmatch(r'\d{4}-\d\d-\d\d \d\d:\d\d',s):
     iso=datetime.strptime(s,'%Y-%m-%d %H:%M').replace(tzinfo=timezone(timedelta(hours=8))).astimezone(timezone.utc).isoformat();precision='minute';basis='lark-cli v1.0.94 f065bf5b Local=Asia/Shanghai'
    elif re.search(r'(Z|[+-]\d\d:\d\d)$',s):
     d=datetime.fromisoformat(s.replace('Z','+00:00'));iso=d.astimezone(timezone.utc).isoformat();precision='ms' if d.microsecond else 'second';basis='source_offset'
   except (ValueError,OverflowError):pass
   if iso:
    for dest in links[('msg',mid)]:save(dest,'feishu_msg',mid,iso,path,field+'.create_time',precision,basis)
   else:skipped['invalid_message_time']+=1
  url=x.get('url','');m=re.search(r'/([^/]+)/-/merge_requests/(\d+)',url) if isinstance(url,str) else None
  if m and isinstance(x.get('merged_at'),str):
   s=x['merged_at']
   if re.search(r'(Z|[+-]\d\d:\d\d)$',s):
    try:datetime.fromisoformat(s.replace('Z','+00:00'))
    except ValueError:pass
    else:
     for dest in links[('mr',m.group(1),m.group(2))]:save(dest,'git_merge',url,s,path,field+'.merged_at','ms' if '.' in s else 'second','source_offset')
  for k,v in x.items():walk(v,path,field+'.'+k)
 elif isinstance(x,list):
  for i,v in enumerate(x):walk(v,path,f'{field}[{i}]')
for sub in ('raw','raw2','raw-git','raw-work','raw-feishu','staging'):
 for p in glob.iglob(f'{base}/{sub}/**/*.json',recursive=True):
  if sub=='staging' and '/raw' not in p and '/drain/' not in p:continue
  try:
   with open(p) as f:walk(json.load(f),p,'$')
  except (ValueError,OSError,RecursionError,UnicodeDecodeError):pass
for folder in args.responses_dir:
 for p in glob.iglob(f'{folder}/*.json'):
  try:
   with open(p) as f: walk(json.load(f),p,'$')
  except (ValueError,OSError,RecursionError,UnicodeDecodeError):pass
out=base+'/writer/plans/activity-backfill-verified.jsonl'
with open(out,'w') as f:
 for k in sorted(found):f.write(json.dumps(found[k],ensure_ascii=False)+'\n')
minutes={r['source_id'] for r in found.values() if r['kind']=='feishu_msg' and r['precision']=='minute'}
with open(base+'/writer/plans/mget-ms-requests.jsonl','w') as f:
 for mid in sorted(minutes):f.write(json.dumps({'message_id':mid,'reason':'获取服务端毫秒精度发送时间','read_only':True},ensure_ascii=False)+'\n')
print(json.dumps({'rows':len(found),'requirements':len({k[0] for k in found}),'tasks':len({k[1] for k in found if k[1]}),'kinds':dict(Counter(k[2] for k in found)),'precision':dict(Counter(x['precision'] for x in found.values())),'mget':len(minutes),'skipped':dict(skipped)},ensure_ascii=False))
