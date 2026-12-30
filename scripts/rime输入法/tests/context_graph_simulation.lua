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
local align=up(mod.func,"lexical_repair")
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
local graph=up(mod.func,"graph_search")
local temporary=assert(arg[2]);rime_api={get_user_data_dir=function()return temporary end}
local function env()
  return {engine={schema={config={get_string=function()return "fixture" end}}}}
end
assert(graph("yigeceshi",env())==nil)
local file=assert(io.open(temporary.."/fixture.gram","wb"));file:write("not a grammar model");file:close()
assert(graph("zailaiyici",env())==nil)
-- Validate every positive dictionary lookup, including bucket-first and
-- bucket-last rows, after repeatedly evicting the 768-entry decoded cache.
up(mod.func,"ensure_table")()
local wt=up(mod.func,"word_table")
local data=up(up(mod.func,"ensure_table"),"DATA")
local n=0
for _,bucket in pairs(data) do
  for py,words,score in bucket:gmatch("([a-z]+)|([^|]+)|([%d%.]+)") do
    n=n+1; local first,second=words:match("^([^,]+),?(.*)$");local v=assert(wt[py],py)
    assert(v[1]==first and v[2]==(second~="" and second or nil) and v[3]==tonumber(score),py)
  end
end
assert(n==30000,n)
assert(wt["aaaaaaaaaaaaaaaaaaaaa"]==nil)
print("CONTEXT_GRAPH_SIM_PASS dictionary_rows="..n)
