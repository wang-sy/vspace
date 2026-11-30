#!/usr/bin/env python3
"""Reconcile mget milliseconds with independently anchored message originals."""
import argparse, json, collections
from datetime import datetime,timezone,timedelta
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--intake-dir', required=True, help='Batch directory containing writer/plans/ and staging/msg-times/')
args = parser.parse_args()
base = args.intake_dir
plans = base + '/writer/plans/'
results=base+'/staging/msg-times/results.jsonl'; unavailable=base+'/staging/msg-times/unreachable.jsonl'
rows=[json.loads(x) for x in open(plans+'activity-evidence-4-expanded.jsonl')]
cache={}
def load(path):
 if path not in cache:
  try:cache[path]=json.load(open(path))
  except (ValueError,OSError):cache[path]=None
 return cache[path]
def objects(x,path='$'):
 if isinstance(x,dict):
  yield path,x
  for k,v in x.items():yield from objects(v,path+'.'+k)
 elif isinstance(x,list):
  for i,v in enumerate(x):yield from objects(v,f'{path}[{i}]')
def match_file(path,mid,minute):
 obj=load(path)
 matches=[(p,x) for p,x in objects(obj) if x.get('message_id')==mid]
 if len(matches)!=1:return None
 p,x=matches[0];chat=x.get('chat_id');at=x.get('create_time')
 return {'path':path,'field':p+'.create_time','chat_id':chat,'create_time':at} if isinstance(chat,str) and chat.startswith('oc_') and at==minute else None
verified={}; counts=collections.Counter(); bad=[]
for n,line in enumerate(open(results),1):
 r=json.loads(line);mid=r['message_id'];cat=r.get('classification')
 if cat=='anchor_failed':bad.append({'message_id':mid,'reason':r.get('reason') or r.get('error'),'classification':cat,'result_path':results,'result_line':n});continue
 epoch=r.get('epoch_ms')
 if not isinstance(epoch,int):counts['bad_epoch']+=1;continue
 utc=datetime.fromtimestamp(epoch/1000,timezone.utc)
 minute=utc.astimezone(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M')
 originals=[]
 for o in r.get('local_originals',[]):
  if o.get('create_time')==minute:
   found=match_file(o.get('path',''),mid,minute)
   if found:originals.append(found)
 chats={o['chat_id'] for o in originals}
 if cat=='verified' and r.get('verified') is True and r.get('verified_by')=='msgid_in_original_chat+minute_match':
  chat=r.get('original_chat_id');basis='msgid_in_original_chat+minute_match'
  originals=[o for o in originals if o['chat_id']==chat]
 elif cat=='unverifiable_local' and len(chats)==1:
  chat=next(iter(chats));basis='msgid_in_original_file+minute_match'
 else:counts['unverified']+=1;continue
 if not originals:counts['unverified']+=1;continue
 # Check the original mget bridge receipt itself, not just the summary row.
 raw=load(r.get('result_path','')); timestamps=raw.get('data',{}).get('timestamps',[]) if isinstance(raw,dict) else []
 matches=[(i,x) for i,x in enumerate(timestamps) if x.get('id')==mid and x.get('epoch_ms')==epoch]
 if len(matches)!=1:counts['mget_mismatch']+=1;continue
 index,_=matches[0]
 verified[mid]={'epoch_ms':epoch,'event_time':utc.isoformat(timespec='milliseconds'),'source_path':r['result_path'],'source_field':f'$.data.timestamps[{index}].epoch_ms','minute_evidence':originals[0], 'verified_by':basis,'chat_id':chat,'result_ref':f'{results}:{n}'}
 counts[basis]+=1
for n,line in enumerate(open(unavailable),1):
 r=json.loads(line);bad.append({'message_id':r.get('message_id'),'reason':r.get('reason') or r.get('error'),'classification':'unreachable','result_path':unavailable,'result_line':n})
with open(plans+'unreachable-anchors.jsonl','w') as f:
 for r in bad:f.write(json.dumps(r,ensure_ascii=False)+'\n')
upgraded=0
for row in rows:
 v=verified.get(row['source_id']) if row.get('kind')=='feishu_msg' else None
 if not v or row.get('precision')!='minute':continue
 # Ensure this requirement's own minute original agrees, not merely the summary.
 old=datetime.fromisoformat(row['event_time'].replace('Z','+00:00'))
 new=datetime.fromisoformat(v['event_time'])
 if old.replace(second=0,microsecond=0)!=new.replace(second=0,microsecond=0):counts['plan_minute_mismatch']+=1;continue
 row['minute_evidence']={'source_path':row['source_path'],'source_field':row['source_field'],'event_time':row['event_time'],'cross_check':v['minute_evidence']}
 row.update({k:v[k] for k in ('event_time','source_path','source_field','verified_by','chat_id','result_ref')});row['precision']='ms';row['tz_basis']='feishu_server_epoch_ms';upgraded+=1
with open(plans+'activity-backfill-verified.jsonl','w') as f:
 for row in rows:f.write(json.dumps(row,ensure_ascii=False)+'\n')
print(json.dumps({'results':dict(counts),'unreachable':len(bad),'verified_ids':len(verified),'upgraded_rows':upgraded,'plan_rows':len(rows)},ensure_ascii=False))
