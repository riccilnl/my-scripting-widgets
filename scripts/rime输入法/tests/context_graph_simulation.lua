-- Inspect the production closures, not a second implementation. No device,
-- personal dictionary or network. The native test suite separately checks
-- live official Octagram, final candidate and real space commit.
local mod=dofile(assert(arg[1]))
local function up(fn,name)
  for i=1,100 do
    local key,value=debug.getupvalue(fn,i)
    if not key then break end
    if key==name then return value end
  end
  error("production helper missing: "..name)
end
local select_repair=up(mod.func,"select_repair")
local support=up(select_repair,"supported_repair")
local align=up(support,"lexical_repair")
local function sentence(t)
  local parts={}
  for _,p in ipairs(t) do parts[#parts+1]=p.text end
  return {text=table.concat(parts),pieces=t}
end
local function w(text,weight) return {text=text,weight=weight} end
assert(not align(sentence({w("今天",-6),w("想",-5),w("早睡",-10.8)}),
                 sentence({w("今天",-6),w("想",-5),w("找谁",-11)})))
assert(not align(sentence({w("我先",-8.9),w("找个",-8),w("座位",-9)}),
                 sentence({w("我",-3.6),w("想找个",-10.7),w("座位",-9)})))
assert(align(sentence({w("触犯",-11),w("的",-1),w("灯",-7)}),
             sentence({w("厨房",-8),w("的",-1),w("灯",-7)})))
assert(align(sentence({w("给",-5),w("哦",-6),w("一点",-7)}),
             sentence({w("给我",-7),w("一点",-7)})))
assert(not align({text="没有",pieces=nil},sentence({w("美友",-6)})))
assert(not align({text="没有",pieces={w("另一个",-10)}},sentence({w("美友",-6)})))
-- Two valid words with the same boundaries must not be rewritten on
-- frequency alone. Test native path weights separately from entry weights.
local function path(weight,...)
  local s=sentence({...})
  s.weight=weight
  return s
end
local weak=path(-30,w("明早",-8),w("打球",-10))
local joined=path(-16,w("明早",-8),w("打拳",-12))
assert(not align(weak,joined) and support(weak,joined))
local intact=path(-28,w("明早",-8),w("浇花",-10))
local alternative=path(-20,w("明早",-8),w("浇水",-11))
assert(not support(intact,alternative))  -- still negative after removing lexical weights
alternative.weight=-19
assert(support(intact,alternative))  -- zero is the acceptance boundary
assert(not support(path(-17,w("明早",-8),w("打球",-10)),path(-8,w("明早",-8),w("打拳",-12))))
assert(not support({text=weak.text,weight=-40,pieces=nil},joined))
local context=up(support,"context_weight")
assert(context(joined)==4)
assert(context({text="明早",weight=-35,pieces=weak.pieces})==nil)
assert(context(path(-20+2*math.log(1e-8),w("下周",-9),w("开会",-11)))==nil)

-- Inspect the actual arbitration helper with a fixed beam, then restore
-- it before verifying the real graph's missing-model behaviour.
local graph=up(select_repair,"graph_search")
local function replace(name,value)
  for i=1,100 do
    if debug.getupvalue(select_repair,i)==name then
      debug.setupvalue(select_repair,i,value)
      return
    end
  end
  error("missing helper: "..name)
end
local function item(py,text,weight,cost)
  return {word=text,py=py,gain=3,cost=cost or 1,
    native={text=text,kind="sentence",weight=weight,chars=4,relation=true}}
end
local raw=path(-38,w("明天",-7),w("爱才",-13))
raw.chars,raw.kind=4,"sentence"
local left=item("mingtiankaicai","明天开采",-25,1.2)
left.native.pieces={w("明天",-7),w("开采",-11)}
local right=item("mingtianmaicai","明天买菜",-15,1.2)
right.native.pieces={w("明天",-7),w("买菜",-10)}
local probe=up(select_repair,"native_query")
replace("native_query",function() error("duplicate native query") end)
replace("graph_search",function() return left.py,12,0.5,{[left.py]=-20,[right.py]=-20.5},-20 end)
local win=select_repair("mingtianaicai",{}, {left,right},{},raw,true)
assert(win and win.word==right.word)
assert(not select_repair("mingtianaicai",{}, {left,right},{},{kind="phrase"},true))
local near=item("jintianxiagu","今天峡谷",-15.1)
local physical=item("jintianxiawu","今天下午",-15)
replace("graph_search",function() return nil,0,0,{},-999 end)
assert(select_repair("jintianxiau",{}, {physical},{},raw,false).word==physical.word)
assert(not select_repair("jintianxiau",{}, {physical,near},{},raw,false))
replace("native_query",probe)
replace("graph_search",graph)
local temporary=assert(arg[2]);rime_api={get_user_data_dir=function()return temporary end}
local function env()
  return {engine={schema={config={get_string=function()return "fixture" end}}}}
end
assert(graph("yigeceshi",env())==nil)
local file=assert(io.open(temporary.."/fixture.gram","wb"));file:write("not a grammar model");file:close()
assert(graph("zailaiyici",env())==nil)
-- Validate every positive dictionary lookup, including bucket-first and
-- bucket-last rows, after repeatedly evicting the 320-entry decoded cache.
up(mod.func,"ensure_table")()
local wt=up(mod.func,"word_table")
local data=up(up(mod.func,"ensure_table"),"DATA")
local limit=up(mod._correct,"direct_limit")
local n=0
for _,bucket in pairs(data) do
  for py,words,score in bucket:gmatch("([a-z]+)|([^|]+)|([%d%.]+)") do
    n=n+1; assert(limit(py)==#py,py); local first,second=words:match("^([^,]+),?(.*)$");local v=assert(wt[py],py)
    assert(v[1]==first and v[2]==(second~="" and second or nil) and v[3]==tonumber(score),py)
  end
end
assert(n==30000,n)
assert(wt["aaaaaaaaaaaaaaaaaaaaa"]==nil)
print("CONTEXT_GRAPH_SIM_PASS dictionary_rows="..n)

-- Packed missing-letter alternatives must equal a full enumeration of the
-- actual installed syllable lexicon, including repeated letters.
local repair_long=up(mod.preferred_filter.func,"long_repair")
local build=up(repair_long,"build")
local variants=up(build,"variants")
mod._still_typing("nihao")
local syllables=up(variants,"syllable_set")
local missing={}
for py in pairs(syllables) do
  for pos=1,#py do
    local raw=py:sub(1,pos-1)..py:sub(pos+1)
    if #raw>0 then local g=missing[raw] or {};g[py]=true;missing[raw]=g end
  end
end
local keys=0
for raw,expected in pairs(missing) do
  local got={};for _,c in ipairs(variants(raw)) do if #c[1]==#raw+1 then got[c[1]]=true end end
  for py in pairs(expected) do assert(got[py],raw..":"..py) end
  for py in pairs(got) do assert(expected[py],raw..":"..py) end
  keys=keys+1
end
assert(keys>400)
local owner={typo_probe={}}
assert(not repair_long(string.rep("nihao",8),owner,{_end=40,type="sentence"}))
assert(not owner.typo_long,"typed intact pinyin must bypass the repair lattice")
assert(not repair_long(string.rep("z",129),owner,{_end=129,type="sentence"}))
assert(not owner.typo_long)
print("LONG_TYPING_SYLLABLE_INDEX_OK "..keys)
