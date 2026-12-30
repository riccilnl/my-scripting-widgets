#!/usr/bin/env python3
"""Report true space commits: one row per frozen group, no top-10 oracle.
Usage: python3 wanxiang_longform_report.py native-compare-with-details.json
Only these developer fixtures are read; this does not record keyboard input.
"""
import json, math, sys
from pathlib import Path
from collections import defaultdict
def edits(a,b):
    d=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        n=[i]
        for j,y in enumerate(b,1):
            n.append(min(d[j]+1,n[j-1]+1,d[j-1]+(x!=y)))
        d=n
    return d[-1]
def q(v,f):
    return sorted(v)[math.ceil(len(v)*f)-1]
rows=json.load(open(sys.argv[1]))["receipts"]
sources={b["id"]:b["rows"] for b in json.loads(Path(__file__).with_name("wanxiang_longform_v105.json").read_text())}
for side in ("before","after"):
    by=defaultdict(list)
    for r in rows: by[r["kind"]].append(r)
    aggregate=defaultdict(lambda:[0,0,0,0])
    for k,rr in by.items():
        corpus,variant=k.split(":"); ref=sources[corpus]
        sid=([r["sid"] for r in ref] if variant.startswith("natural") else
             list(dict.fromkeys(r["sid"] for r in ref)))
        assert len(sid)==len(rr)
        sentences=defaultdict(lambda:["",""])
        for i,r in zip(sid,rr):
            sentences[i][0]+=r["expected"];sentences[i][1]+=r[side+"_commit"]
        count=sum(len(g) for g,_ in sentences.values())
        n=sum(edits(g,a) for g,a in sentences.values())
        correct=sum(g==a for g,a in sentences.values())
        aggregate[variant]=[x+y for x,y in zip(aggregate[variant],[n,count,correct,len(sentences)])]
        ms=[t[0] for r in rr for t in r[side+"_keys_ms"]]
        print(side,k,"edits",n,"/",count,"accuracy",round(100*(1-n/count),2),
              "exact commits",sum(r["expected"]==r[side+"_commit"] for r in rr),"/",len(rr),
              "keys",len(ms),"CPU P50/P95 ms",round(q(ms,.5),2),round(q(ms,.95),2))
    for k,(n,count,correct,num) in aggregate.items():
        print(side,"ALL",k,"1-CER",round(100*(1-n/count),2),"errors",n,"/",count,"exact sentences",correct,"/",num)
