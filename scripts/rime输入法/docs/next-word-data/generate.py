#!/usr/bin/env python3
"""Build offline next-word statistics from Tatoeba CMN. Python 3 stdlib, no input leaves device."""
import sys,json,re,collections,math,hashlib,gzip,bz2,urllib.request,time,concurrent.futures, pathlib,functools
R=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else '.')
URL={'sent':'https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences_detailed.tsv.bz2','seg':'https://raw.githubusercontent.com/fxsjy/jieba/v0.42.1/jieba/dict.txt','t2s':'https://raw.githubusercontent.com/BYVoid/OpenCC/ver.1.1.9/data/dictionary/TSCharacters.txt'}
def load(k):
 p=R/('source-'+k)
 if not p.exists(): p.write_bytes(urllib.request.urlopen(URL[k],timeout=90).read())
 return k,p.read_bytes()
with concurrent.futures.ThreadPoolExecutor(3) as pool: src=dict(pool.map(load,URL))
prov={k:{'url':URL[k],'sha256':hashlib.sha256(v).hexdigest(),'bytes':len(v)} for k,v in src.items()}
simp={ord(a):b.split(' ')[0] for a,b in (l.split('\t') for l in src['t2s'].decode().splitlines() if l and not l.startswith('#')) if len(a)==1}
V={}; han=re.compile(r'[\u3400-\u9fff]+')
for l in src['seg'].decode().splitlines():
 a=l.split()
 if len(a)>=2 and a[1].isdigit() and han.fullmatch(a[0]):V[a[0]]=int(a[1])
total=sum(V.values()); unk=-math.log(total); logs={w:math.log(n)+unk for w,n in V.items() if n}; maxlen=max(map(len,V))
@functools.lru_cache(maxsize=20000)
def words(chars):
 # Deterministic exact maximum likelihood segmentation; tie break by longer word.
 n=len(chars); dp=[(0,0)]*(n+1)
 for i in range(n-1,-1,-1):
  best=(unk+dp[i+1][0],i+1)
  for j in range(i+1,min(i+maxlen,n)+1):
   f=logs.get(chars[i:j])
   if f is not None: best=max(best,(f+dp[j][0],j))
  dp[i]=best
 out=[];i=0
 while i<n: j=dp[i][1];out.append(chars[i:j]);i=j
 return tuple(out)
train=collections.defaultdict(collections.Counter); hold=collections.Counter(); ids=set(); attribution=[]; seen=set(); tr=te=0
sequences = [[], []] if '--contexts' in sys.argv else None
for l in bz2.decompress(src['sent']).decode().splitlines():
 fields=l.split('\t')
 if len(fields)<4 or fields[1]!='cmn':continue
 id_,lang,raw,author=fields[:4]; s=raw.translate(simp)
 if s in seen:continue
 seen.add(s); istest=(int.from_bytes(hashlib.sha256(s.encode()).digest()[:4],'big')%10==0)
 if istest:te+=1
 else:
  tr+=1;attribution.append((id_,author))
 for run in han.findall(s):
  w=words(run)
  if sequences is not None and len(w)>1: sequences[int(istest)].append(w)
  for a,b in zip(w,w[1:]):
   if not (1<=len(a)<=6 and 1<=len(b)<=5):continue
   if istest:hold[a,b]+=1
   else: train[a][b]+=1
def enc(obj):return json.dumps(obj,ensure_ascii=False,separators=(',',':'),sort_keys=True).encode()
print('PROV', json.dumps(prov)); print('TRAIN',tr,'HOLDOUT',te, 'pairs',sum(hold.values()), 'head pairs with len>=2',sum(c for (a,b),c in hold.items() if len(a)>1),flush=True)
summary={}
for thresh,cap in [(2,5),(3,5),(4,5),(2,3)]:
 d={k:[b for b,c in sorted(ct.items(),key=lambda t:(-t[1],t[0]))[:cap] if c>=thresh] for k,ct in train.items()}; d={k:v for k,v in d.items() if v}
 raw=enc(d); name=f'f{thresh}k{cap}'; (R/(name+'.json')).write_bytes(raw); stats={}
 for mask,okhead in [('all',lambda a:True),('multi',lambda a:len(a)>1)]:
  ev=[(a,b,n) for (a,b),n in hold.items() if okhead(a)]
  stats[mask]={'all':sum(n for a,b,n in ev),'hasHead':sum(n for a,b,n in ev if a in d),'top1':sum(n for a,b,n in ev if d.get(a,[None])[0]==b),'topK':sum(n for a,b,n in ev if b in d.get(a,[]))}
 stats['heads']=len(d);stats['bytes']=len(raw);stats['gzipBytes']=len(gzip.compress(raw,mtime=0));stats['sample']={a:d.get(a,[]) for a in ['今天','我们','天气','如果','可以','已经','这个','明天','晚上','中国','公司','现在','早上','下班','你好','开会','真的','下周','我想']}
 summary[name]=stats;print(name,json.dumps(stats,ensure_ascii=False),flush=True)
# Deterministic source used by the keyboard. Keep the raw source snapshot whose
# checksums are in stats.json; the public Tatoeba URL changes on export.
table=json.loads((R/'f2k5.json').read_bytes())
buckets=[[] for _ in range(128)]
for word, candidates in sorted(table.items()):
 buckets[ord(word[-1])%len(buckets)].append(word+' '+' '.join(candidates))
(R/'PostCommitData.ts').write_text('// Derived word-pair counts from Tatoeba; see third-party/next-word-notice.txt.\n// Shard on the last UTF-16 code unit; no per-keystroke parsing.\nexport const NEXT_WORD_BUCKETS: readonly string[] = [\n'+',\n'.join(json.dumps('\n'.join(b),ensure_ascii=False) for b in buckets)+'\n];\n')
(R/'stats.json').write_bytes(enc({'sources':prov,'train':tr,'test':te,'summary':summary}))
(R/'attribution.tsv.gz').write_bytes(gzip.compress(''.join(k+'\t'+v+'\n' for k,v in attribution).encode(),mtime=0))


if sequences is not None:
 for name, rows in zip(('train','validation'), sequences):
  (R/(name+'.json')).write_bytes(enc(rows))
