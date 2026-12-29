local asset, corpus, output=arg[1],arg[2],arg[3]
local collected
function Candidate(kind,start,finish,text,comment) return {kind=kind,start=start,_end=finish,text=text,comment=comment} end
function yield(cand) collected[#collected+1]=cand end
local mod=dofile(asset)
local fd=assert(io.open(output,"w"));local count=0;local times={};local started=os.clock()
for line in io.lines(corpus) do
  local s=line:match("([^\t]+)$")
  for j=1,#s do
    local raw=s:sub(1,j);collected={};local before=os.clock();mod.func(raw,nil,nil);times[#times+1]=(os.clock()-before)*1000;count=count+1
    local encoded={raw};for _,c in ipairs(collected) do encoded[#encoded+1]=table.concat({c.kind,c.start,c._end,c.text,c.comment,string.format("%.12f",c.quality)},"|") end
    fd:write(table.concat(encoded,"\t"),"\n")
  end
end
fd:close();local elapsed=(os.clock()-started)*1000;table.sort(times);collectgarbage("collect");print(string.format("%d keys p50 %.4f ms p95 %.4f ms elapsed %.2f ms memory %.1f KiB",count,times[math.floor(count*.5)],times[math.floor(count*.95)],elapsed,collectgarbage("count")))
