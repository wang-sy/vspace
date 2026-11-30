#!/usr/bin/env python3
"""Conservative offline join: applied/inherited stable IDs to structured raw events."""
import argparse, json, glob, re, sqlite3
from datetime import datetime, timezone
from collections import defaultdict, Counter
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--intake-dir', required=True, help='Batch directory containing writer/, staging/ and raw inputs')
parser.add_argument('--snapshot', required=True, type=Path, help='VSpace SQLite snapshot to read')
args = parser.parse_args()
base = args.intake_dir
db = sqlite3.connect(args.snapshot.resolve().as_uri() + '?mode=ro', uri=True)
req={x[0] for x in db.execute('select id from Requirement')}
tasks=dict(db.execute('select id,requirementId from Task'))
links=defaultdict(set)
def add(reqid,key):
 reqid=tasks.get(reqid,reqid)
 if reqid not in req or not isinstance(key,str): return
 m=re.search(r'om_[a-zA-Z0-9]+',key)
 if m: links[('msg',m.group())].add(reqid)
 m=re.search(r'git:mr:([^:]+):(\d+)',key)
 if m: links[('mr',m.group(1),m.group(2))].add(reqid)
for name in ('writer/APPLIED.jsonl','staging/merge/inherited.jsonl'):
 for line in open(base+'/'+name):
  try: o=json.loads(line)
  except ValueError: continue
  rid=o.get('target_req_id') or o.get('target_id')
  for k in [o.get('source_key'),*(o.get('source_keys') or [])]: add(rid,k)
found={}; ambiguous=Counter()
def walk(x,path,field):
 if isinstance(x,dict):
  mid=x.get('message_id'); t=x.get('create_time')
  if mid and t and ('msg',mid) in links:
   # Naive formatted strings have no documented timezone, so are not eligible.
   s=str(t)
   if re.fullmatch(r'\d{13}',s): iso=datetime.fromtimestamp(int(s)/1000,timezone.utc).isoformat()
   elif re.search(r'(Z|[+-]\d\d:\d\d)$',s):
    try: iso=datetime.fromisoformat(s.replace('Z','+00:00')).isoformat()
    except ValueError: iso=None
   else: iso=None; ambiguous['naive_message']+=1
   if iso:
    for rid in links[('msg',mid)]: found[(rid,'feishu_msg',mid)]=dict(req_id=rid,kind='feishu_msg',source_id=mid,event_time=iso,source_path=path,source_field=field+'.create_time',ready=True,verified=True,status=None)
  url=x.get('url',''); m=re.search(r'/([^/]+)/-/merge_requests/(\d+)',url) if isinstance(url,str) else None
  if m and x.get('merged_at'):
   key=('mr',m.group(1),m.group(2)); s=x['merged_at']
   if re.search(r'(Z|[+-]\d\d:\d\d)$',s):
    for rid in links[key]: found[(rid,'git_merge',url)]=dict(req_id=rid,kind='git_merge',source_id=url,event_time=s,source_path=path,source_field=field+'.merged_at',ready=True,verified=True,status=None)
  for k,v in x.items(): walk(v,path,field+'.'+k)
 elif isinstance(x,list):
  for i,v in enumerate(x): walk(v,path,f'{field}[{i}]')
for sub in ('raw','raw2','raw-git','staging'):
 for p in glob.iglob(f'{base}/{sub}/**/*.json',recursive=True):
  try:
   with open(p) as f: walk(json.load(f),p,'$')
  except (ValueError,OSError,RecursionError): pass
out=base+'/writer/plans/activity-backfill-verified.jsonl'
with open(out,'w') as f:
 for k in sorted(found): f.write(json.dumps(found[k],ensure_ascii=False)+'\n')
print(json.dumps({'rows':len(found),'requirements':len({k[0] for k in found}),'kinds':dict(Counter(k[1] for k in found)),'skipped':dict(ambiguous)},ensure_ascii=False))
