-- Simulation for the production typo-correction Lua translator.
-- Usage: luajit correction_simulation.lua <extracted typo_corrector.lua>
local path = assert(arg[1], "corrector lua path required")

local yielded = {}
function Candidate(kind, start, finish, text, comment)
  return { type = kind, start = start, _end = finish, text = text, comment = comment }
end
function yield(cand)
  yielded[#yielded + 1] = cand
end

local mod = dofile(path)
assert(type(mod) == "table" and type(mod.func) == "function", "translator module shape")

local assertions = 0
local function check(cond, message)
  assertions = assertions + 1
  assert(cond, message)
end

local function seg_for(input, tags)
  return {
    start = 0,
    _end = #input,
    has_tag = function(_, tag) return tags[tag] == true end
  }
end

local function run(input, tags)
  yielded = {}
  mod.func(input, seg_for(input, tags or { abc = true }), nil)
  return yielded
end

local function texts(list)
  local out = {}
  for i, cand in ipairs(list) do out[i] = cand.text end
  return out
end

local function contains(list, word)
  for _, cand in ipairs(list) do
    if cand.text == word then return true end
  end
  return false
end

-- Adjacent-key typo: intended ru, typed eu. Short syllables have many
-- neighbours, so ru must at least be offered.
check(contains(run("eu"), "如"), "eu offers 如")
check(contains(run("eumen"), "入门"), "eumen offers 入门")

-- Transposition and missing-letter typos rank the intended word first.
check(texts(run("zhognguo"))[1] == "中国", "zhognguo -> 中国 first")
check(texts(run("zhogguo"))[1] == "中国", "zhogguo -> 中国 first")
check(texts(run("jintain"))[1] == "今天", "jintain -> 今天 first")

-- Phrase-level correction: intended rangwokankan, typed rangeokankan
-- (w/e adjacent). The phrase is not a dictionary word; segmentation
-- scoring must still rank 让我看看 first.
check(texts(run("rangeokankan"))[1] == "让我看看", "rangeokankan -> 让我看看 first")
check(run("rangeokankan")[1].quality == -1.25, "correct composition gets a native priority signal")
check(#run("rangwokankan") == 0, "rangwokankan no correction")
check(#run("womenquchifanba") == 0, "correct phrase no correction")

-- Correct spellings and in-progress prefixes never trigger.
check(#run("zhongguo") == 0, "zhongguo no correction")
check(#run("xuexiao") == 0, "xuexiao no correction")
check(#run("zhong") == 0, "zhong prefix no correction")
check(#run("zho") == 0, "zho prefix no correction")
check(#run("woxiangni") == 0, "woxiangni no correction")

-- Guards: non-abc segment, digits, too short.
check(#run("zhognguo", {}) == 0, "non-abc segment skipped")
check(#run("zhong1") == 0, "digit input skipped")
check(#run("e") == 0, "single letter skipped")

-- Candidate shape: correction type, corrected pinyin comment, low quality.
local first = run("zhognguo")[1]
check(first.type == "typo_correction", "candidate type")
check(first.comment == "zhongguo", "candidate comment is corrected pinyin")
check(first.quality < 0, "candidate quality below exact matches")
check(first.start == 0 and first._end == 8, "candidate span covers segment")


-- The user's actual typo: "lin ge ai" (intended ling wai). "另外" is
-- the direct dictionary match for the most likely one-edit correction.
local lin = run("lingeai")
check(lin[1].text == "另外" and lin[1].comment == "lingwai", "lingeai -> 另外")
check(lin[1].quality == -1.25, "high-confidence signal is still below native exact quality")
check(lin[2].text == "领带" and lin[2].quality <= -1.5, "alternative not promoted")
check(#run("lingwai") == 0, "correct lingwai spelling stays native")
-- Missing key inside a sentence: wojuedejiuzheyang typed without the j in
-- jiu. The typed spelling is non-segmentable and the repair gain is very
-- large, so it must carry the promotion quality, not stay buried.
local missing = run("wojuedeiuzheyang")
check(missing[1].text == "我觉得就这样" and missing[1].comment == "wojuedejiuzheyang",
  "wojuedeiuzheyang -> 我觉得就这样 first")
check(missing[1].quality == -1.0, "missing-key sentence repair reaches first page")
check(#run("wojuedejiuzheyang") == 0, "correct wojuedejiuzheyang stays native")
local ambiguous = run("lingea")
check(ambiguous[1] and ambiguous[1].quality <= -1.5, "ambiguous prefix not preferred")

local function ranked(raw, candidates)
  yielded = {}
  local iterated = 0
  mod.preferred_filter.func({
    iter = function()
      local i = 0
      return function()
        i = i + 1
        if candidates[i] then iterated = iterated + 1 end
        return candidates[i]
      end
    end
  }, { engine = { context = { input = raw } } })
  check(iterated == #candidates and #yielded == #candidates, "filter neither drops nor duplicates candidates")
  return yielded
end
local sentence = Candidate("sentence", 0, 7, "林哥哎", "")
local learned = Candidate("user_phrase", 0, 7, "林歌爱", "")
local regular = Candidate("phrase", 0, 7, "林阁艾", "")
local lower = Candidate("sentence", 0, 7, "林个爱", "")
local ordered = ranked("lingeai", {sentence, lin[1],lin[2],lin[3]})
check(ordered[1] == lin[1] and ordered[2] == sentence and ordered[3] == lin[2], "preferred correction moves above generated sentence")
ordered = ranked("lingeai", {sentence,lower,lin[1],lin[2]})
check(ordered[1] == lin[1] and ordered[2] == sentence and ordered[3] == lower, "multiple generated sentences stay available")
for _,native in ipairs({learned,regular}) do
  ordered = ranked("lingeai",{native,lin[1],sentence})
  check(ordered[1] == native, "exact and learned first choices retain order")
  ordered = ranked("lingeai",{sentence,native,lin[1]})
  check(ordered[1] == sentence and ordered[2] == native, "full native words are never passed")
end
ordered = ranked("lingea",{Candidate("sentence",0,6,"林个啊",""), ambiguous[1]})
check(ordered[1].text == "林个啊", "low-confidence correction cannot displace normal auto-sentence")
local exact = Candidate("phrase",0,7,"另外","")
ordered = ranked("lingwai",{exact, Candidate("sentence",0,7,"另歪","")})
check(ordered[1] == exact, "exact correct spelling remains native")
-- Multi-word typo priority must work in the native candidate stream,
-- not merely be the first result inside the isolated Lua translator.
for raw,word in pairs({rangeokankan="让我看看",woemnquchifan="我们去吃饭",rangwokankna="让我看看"}) do
  local corrections=run(raw)
  check(corrections[1].text == word and corrections[1].quality == -1.25,
    raw .. " credible multi-word edit")
  local automatic=Candidate("sentence",0,#raw,"机器拼句","")
  local menu=ranked(raw,{automatic,corrections[1]})
  check(menu[1].text==word,raw .. " beats generated sentence")
  for _,kind in ipairs({"phrase","user_phrase"}) do
    local real=Candidate(kind,0,#raw,"真实词条","")
    check(ranked(raw,{real,corrections[1]})[1]==real,raw .. " preserves native " .. kind)
  end
end
local jin = run("jintain")
ordered = ranked("jintain",{Candidate("sentence",0,7,"金台恩",""),jin[1]})
check(ordered[1].text == "今天", "generalizes to independent high-confidence transposition")

-- Physical repeated keys at beginning, middle and end. No word-specific
-- rules: the dictionary, edit cost and gain-margin determine the candidate.
for _, raw in ipairs({"nnihao","niihao","nihaao","nihaoo"}) do
  local corrections = run(raw)
  check(corrections[1].text == "你好", raw .. " first correction")
  check(corrections[1].quality == -1.25, raw .. " high-confidence repeated-key typo")
  local menu = ranked(raw,{Candidate("sentence",0,#raw,"生成句",""),corrections[1]})
  check(menu[1].text == "你好", raw .. " native menu priority signal")
end
local sentence_typo = run("nnihaoshijie")
check(sentence_typo[1].text == "你好世界" and sentence_typo[1].quality == -1.25,
  "repeated physical key in a multi-word sentence")
for raw,target in pairs({taen="他们",woen="我们",sheme="什么",meiou="没有",fazan="发展",
  wonen="我们"}) do
  check(contains(run(raw),target), raw .. " complete dictionary recovery")
end

for _, raw in ipairs({"meiyo","tiananme","daibia","xueyua","guidin","ziyua"}) do
  local correction = run(raw)[1]
  check(not correction or correction.quality <= -1.5, raw .. " unfinished dictionary prefix never promoted")
end
check(#run("nihao")==0 and #run("niha")==0 and #run("lingwai")==0,
  "correct and unfinished ordinary pinyin unaffected")
-- Multi-word missing keys need not be physically adjacent to the keys
-- left behind, and a composition can span more than sixteen letters.
for raw, word in pairs({
  gnggangkaishi="刚刚开始",
  womnyiqichifan="我们一起吃饭",
  nengbunenggeiwokajkan="能不能给我看看",
  wmoenyijingzhidaole="我们已经知道了",
  zhendehenkaidin="真的很开心"
}) do
  local c=run(raw)
  check(c[1] and c[1].text==word and c[1].quality==-1.25,
    raw .. " confident multi-word physical repair")
  check(ranked(raw,{Candidate("sentence",0,#raw,"机器拼句",""),c[1]})[1].text==word,
    raw .. " real candidate order signal")
end
for _,raw in ipairs({"ganggangkaishi","womenyiqichifan","nengbunenggeiwokankan",
  "womenyijingzhidaole","zhendehenkaixin","womenyiqichifa","nengbunenggeiwokan"}) do
  local c=run(raw)[1]
  check(not c or c.quality~=-1.25,raw.." correct/unfinished spelling protected")
end

-- Compare one-edit local scoring to a complete independent re-decode.
-- Introspect the module's local functions only in the test environment:
-- no product diagnostic hooks or new user-facing filtering.
local function upvalue(fn, name)
  for i=1,64 do
    local key,value=debug.getupvalue(fn,i)
    if not key then break end
    if key==name then return value end
  end
  error("missing scoring helper "..name)
end
local prefix_scores=upvalue(mod._phrase_correct,"prefix_scores")
local suffix_scores=upvalue(mod._phrase_correct,"suffix_scores")
local edited_score=upvalue(mod._phrase_correct,"edited_score")
local omitted=upvalue(mod._phrase_correct,"each_omitted_key")
-- Check extensions, deletion, replacement and a separate scoring caller.
-- Reuse the same lexical prefix only for the active, advancing spelling.
mod._decode("a")
for _,s in ipairs({"wo","wome","women","womeny","womenyiqi","women","woemn","woemnqu","womenqu"}) do
  local current = prefix_scores(s)
  local separate = prefix_scores("zhongguo", {})
  check(separate ~= current, "independent scoring must not alias the active prefix")
  for j=1,#s do
    local expected = mod._decode(s:sub(1,j))
    check(current[j] == expected or (current[j] and expected and math.abs(current[j]-expected)<1e-8),
      "cached prefix must equal a fresh decode at each endpoint")
  end
end
local letters="abcdefghijklmnopqrstuvwxyz"
-- Include valid, invalid and long pinyin strings, and edits at every
-- boundary, including a transposition between two dictionary tokens.
for _,raw in ipairs({"womenyiqichifan","gnggangkaishi","zhendehenkaidin",
  "nihaoshijie","rangwokankna","zxhowomnyiqi","nengbunenggeiwokankan","zhongguo"}) do
  mod._decode(raw)
  local memo={}
  local prefix=prefix_scores(raw,memo)
  local suffix=suffix_scores(raw,memo)
  local function equal_score(v,a,b)
    local actual=edited_score(raw,v,prefix,suffix,memo,a,b)
    local expected=mod._decode(v,memo)
    check((actual==nil and expected==nil) or
      (actual~=nil and expected~=nil and math.abs(actual-expected)<1e-8),
      raw.." -> "..v.." incremental score differs from full decode")
  end
  for i=1,#raw do
    local pre,post=raw:sub(1,i-1),raw:sub(i+1)
    equal_score(pre..post,i-1,i)
    for j=1,26,5 do
      local letter=letters:sub(j,j)
      if letter~=raw:sub(i,i) then equal_score(pre..letter..post,i-1,i) end
    end
    if i<#raw and raw:sub(i,i)~=raw:sub(i+1,i+1) then
      equal_score(pre..raw:sub(i+1,i+1)..raw:sub(i,i)..raw:sub(i+2),i-1,i+1)
    end
  end
  for i=0,#raw do
    for j=1,26,5 do
      equal_score(raw:sub(1,i)..letters:sub(j,j)..raw:sub(i+1),i,i)
    end
  end
end
-- Every position of an ordinary multi-word phrase can be a missing key.
-- The generator may retrieve the last character too; ranking keeps a
-- literal unfinished prefix below an actual native choice.
for _,py in ipairs({"womenyiqichifan","ganggangkaishi","zhendehenkaixin","rangwokankan"}) do
  for i=1,#py do
    local raw=py:sub(1,i-1)..py:sub(i+1)
    local found=false
    omitted(raw,function(v,cost,a,b,c) if v==py then found=true end end)
    check(found,"all missing positions indexed: "..raw.." -> "..py)
  end
end
-- Native semantic retranslation is optional and must stay a separate,
-- read-only translator namespace. This deterministic fixture tests the
-- integration and fallbacks; actual language scoring is verified using the
-- official native Wanxiang runner, not these mocked weights.
local config_values={
  ["translator/dictionary"]="fixture_dictionary",
  ["translator/prism"]="fixture_prism",
  ["grammar/language"]="fixture_grammar",
  ["translator/max_homophones"]=8
}
local config_writes={}
local cfg={}
function cfg:get_string(key) return config_values[key] end
function cfg:get_int(key) return config_values[key] end
function cfg:get_bool(key) return config_values[key] end
local function write_config(_, key, value)
  config_writes[#config_writes+1]=key
  config_values[key]=value
  return true
end
cfg.set_string=write_config;cfg.set_bool=write_config;cfg.set_int=write_config
local responses={}
local native_calls=0
local translator_created=0
function Segment(a,b)return{start=a,_end=b,tags={}}end
function Set(v)return v end
Component={Translator=function(engine,namespace,klass)
  check(namespace=="rime_keyboard_typo_probe" and klass=="script_translator","separate native probe")
  check(config_values[namespace.."/enable_user_dict"]==false,"probe learning explicitly disabled")
  translator_created=translator_created+1
  return {query=function(_,py,seg)
    native_calls=native_calls+1
    check(seg.start==0 and seg._end==#py and seg.tags[1]=="abc","complete corrected native segment")
    local row=responses[py]
    return {iter=function()
      local emitted=false
      return function()
        if emitted or not row then return end
        emitted=true
        return {start=0,_end=#py,text=row[1],type=row[2],get_genuine=function()
          return {to_phrase=function()return {weight=row[3]} end,
            to_sentence=function()return row[4] and {entrys=row[4]} or nil end}
        end}
      end
    end}
  end}
end}
local env={engine={schema={config=cfg,schema_id="fixture"},context={input=""}}}
mod.init(env)
check(translator_created==1 and env.typo_probe,"native component initialized")
for _,k in ipairs(config_writes)do check(k:find("^rime_keyboard_typo_probe/")~=nil,"no main schema mutation")end
check(config_values["translator/dictionary"]=="fixture_dictionary","main dictionary unchanged")
local function native_run(raw, data, raw_first, native_kind)
  responses=data;env.engine.context.input=raw;yielded={}
  mod.func(raw,seg_for(raw,{abc=true}),env)
  local cs=yielded
  if raw_first then
    yielded={}
    local candidates={Candidate(native_kind or "sentence",0,#raw,raw_first,"")}
    for _,c in ipairs(cs)do candidates[#candidates+1]=c end
    mod.preferred_filter.func({iter=function()local i=0;return function()i=i+1;return candidates[i]end end},env)
    cs=yielded
  end
  check(env.engine.context.input==raw,"never rewrites live input")
  return cs
end
-- A one-key substitution in otherwise complete pinyin can receive the
-- highest *native* score by copying a neighbouring character across a word
-- boundary. It must remain selectable, but not displace what was typed.
local echo_raw="nixiangheredema"
local echo_py="nixianghededema"
local function native_echo(original,alternative,parts)
  local vals={[echo_raw]={original,"sentence",-34.5},
              [echo_py]={alternative,"sentence",-28.0,parts}}
  return native_run(echo_raw,vals,original)
end
local unwanted="你想喝的的吗"
local original="你想喝热的吗"
local echo=native_echo(original,unwanted,{{text="你想喝"},{text="的"},{text="的吗"}})
check(echo[1].text==original and contains(echo,unwanted),
      "a newly duplicated cross-word character cannot overrule valid input")
-- Same mechanism, independent character, other side of the word boundary.
echo=native_echo("同学想想走","同学想想想",{{text="同学"},{text="想想"},{text="想"}})
check(echo[1].text=="同学想想走","a copied left neighbour is also protected")
echo=native_echo("刚想问么","刚想问问",{{text="刚想"},{text="问问"}})
check(echo[1].text=="刚想问问","a genuine within-word reduplication is still eligible")
echo=native_echo("想慢慢走","请慢慢走",{{text="请慢"},{text="慢走"}})
check(echo[1].text=="请慢慢走","an unchanged repeat elsewhere is not evidence against the edit")

local raw="xigqudeshiqing"
local values={
  xigqudeshiqing={"西岗区的事情","sentence",-76.13},
  xingqudeshiqing={"兴趣的事情","sentence",-55.02},
  xiqudeshiqing={"洗去的事情","sentence",-56.60},
  xigudeshiqing={"西固的事情","sentence",-56.96}
}
check(native_run(raw,values,"西岗区的事情")[1].text=="兴趣的事情",
  "native language-model improvement can resolve an uncertain physical repair")
check(native_run(raw,values,"用户词","user_phrase")[1].text=="用户词","learned native phrase preserved")
check(native_run("jingchangqkanshu",{
  jingchangqkanshu={"经常去看书","sentence",-55.52},
  jingchangqianshu={"经常签署","sentence",-52.93},
  jingchangkanshu={"经常看书","sentence",-51.05},
  jingchangqikanshu={"经常其看书","sentence",-74.88}
},"经常去看书")[1].text=="经常去看书","do not replace already natural native sentence")
check(native_run("gandongdeliuulei",{
  gandongdeliulei={"感动得流泪","phrase",-16.1}
})[1].text=="感动得流泪","native retranslation resolves the corrected code's homophones")
check(native_run("jingchangwukanshu",{
  jingchangwukanshu={"经常无看书","sentence",-76.49},
  jingchangqukanshu={"经常去看书","sentence",-54.91}
},"经常无看书")[1].text=="经常去看书","weak native sentence gets bounded additional hypotheses")
check(native_run("niqshangbanlema",{
  niqshangbanlema={"你去上班了吗","sentence",-76.81},
  nishangbanlema={"你上班了吗","sentence",-57.06},
  niqushangbanlema={"你去上班了吗","sentence",-76.11},
  niqishangbanlema={"你骑上办了吗","sentence",-82.43}
},"你去上班了吗")[1].text=="你去上班了吗","do not delete a meaningful character from a full native expansion")
check(native_run("liudianqichang",{
  liudianqichang={"六点起常","sentence",-56.46},
  liuxianqichang={"六显气场","sentence",-57.21},
  liudianqiuchang={"六点球场","sentence",-56.58},
  liudianqichuang={"六点起床","phrase",-12.67}
},"六点起常")[1].text=="六点起床","whole native dictionary phrase beats a weak generated sentence")
check(native_run("womenyaozaodinchuqu",{
  womenyaozaodinchuqu={"我们要造地拿出去","sentence",-86.54},
  womenyaozaodianchuqu={"我们要早点出去","sentence",-79.50},
  womenyaozaodichuqu={"我们要造地出去","sentence",-82.03},
  womenyaozaoxinchuqu={"我们要糟心出去","sentence",-81.47}
},"我们要造地拿出去")[1].text=="我们要早点出去","missing key splitting native syllables uses whole-path evidence")
check(native_run(raw,values,"用户上下文句")[1].text=="用户上下文句","do not impose a new semantic choice on a different native contextual sentence")
check(native_run("guashangdianhia",{
  guashangdianhia={"挂上点还","sentence",-76.22},
  guashangdianhua={"挂上电话","sentence",-54.78},
  guashangdianhai={"挂上点还","sentence",-76.22},
  guashangdianjia={"挂上电价","sentence",-56.28},
  guashangdianshia={"挂上电视啊","sentence",-59.10}
},"挂上点还")[1].text=="挂上电话","strong physical repair not displaced by a weaker spelling")
check(native_run("nizaishangidanma",{
  nizaishangdianma={"你再上点吗","sentence",-60.67},
  nizaishangdanma={"你再上单码","sentence",-61.99}
})[1].text=="你在商店吗","no raw evidence for replacing the old uncertain sentence homophone")
check(native_run("nizzaishangdianma",{
  nizzaishangdianma={"你在在商店吗","sentence",-80.88},
  nizaishangdianma={"你再上点吗","sentence",-60.67}
},"你在在商店吗")[1].text=="你在商店吗","repeated-key correction preserves existing native context")
-- No complete raw code: compare already generated full native sentences
-- using genuine grammar weights, and preserve the local fallback when
-- the native model is absent or its components are not available.
local grammar_rows={
  yihouhuiyoujizhi={"以后会有机制","sentence",-19.55355,{{weight=-8},{weight=-9},{weight=-9}}},
  yihouhuiyoujihu={"以后会有几乎","sentence",-22.27864,{{weight=-8},{weight=-9},{weight=-9}}},
  yihouhuiyoujishi={"以后会有及时","sentence",-18.17670,{{weight=-8},{weight=-9},{weight=-9}}},
  yihouhuiyoujiji={"以后会有机极","sentence",-20.40912,{{weight=-8},{weight=-9},{weight=-9}}},
  yihouhuiyoujihui={"以后会有机会","sentence",-17.37918,{{weight=-8},{weight=-9},{weight=-9}}}
}
local old_calls=native_calls
local missing=native_run("yihouhuiyoujihi",grammar_rows)
local actual_queries=native_calls-old_calls
check(missing[1].text=="以后会有机会","full-sentence grammar orders repaired paths without raw translation")
for _,r in pairs(grammar_rows)do
  -- Grammar::Evaluate uses log(1e-8) when no model is active.
  r[4]={{weight=r[3]-2*math.log(1e-8)},{weight=0}}
end
old_calls=native_calls
local no_model=native_run("yihouhuiyoujihi",grammar_rows)
check(no_model[1].text~="以后会有机会","no-model fallback preserves original local rank")
check(native_calls-old_calls==actual_queries,"no extra native queries for sentence ranking")
check(native_calls>0,"native probe used")
mod.fini(env)
check(env.typo_probe==nil,"no retained native translator after teardown")
local without_model={engine={schema={config=cfg,schema_id="fixture"},context={input=""}}}
config_values["grammar/language"]=nil
mod.init(without_model)
check(not without_model.typo_probe and translator_created==1,"no semantic probe without a sentence model")
config_values["grammar/language"]="fixture_grammar"
config_values["translator/enable_sentence"]=false
mod.init(without_model)
check(not without_model.typo_probe and translator_created==1,"disabled sentence composition remains disabled")
-- The selected schema's actual contextual preference must apply equally to
-- native input and the read-only correction probe. Disabled and absent
-- settings stay disabled; the probe never changes the main translator.
config_values["translator/enable_sentence"]=true
for _, enabled in ipairs({true,false}) do
  config_values["translator/contextual_suggestions"]=enabled
  local inherited={engine={schema={config=cfg,schema_id="fixture"},context={input=""}}}
  mod.init(inherited)
  check(inherited.typo_probe~=nil,"contextual translator initialized")
  check(config_values["rime_keyboard_typo_probe/contextual_suggestions"]==enabled,
    "correction probe honors the selected schema contextual setting")
  check(config_values["translator/contextual_suggestions"]==enabled,"main contextual setting unchanged")
  mod.fini(inherited)
end
config_values["translator/contextual_suggestions"]=nil
local default_context={engine={schema={config=cfg,schema_id="fixture"},context={input=""}}}
mod.init(default_context)
check(config_values["rime_keyboard_typo_probe/contextual_suggestions"]==false,"absent contextual setting defaults off")
mod.fini(default_context)
-- General one-neighbor reserve may recover complete native vocabulary
-- that falls below the five compact-table candidates. It does not alter
-- their selection/promotion and has no standalone native candidate.
for _,pair in ipairs({
  {"ganean","ganwan"},{"eandian","wandian"},
  {"muanhe","nuanhe"},{"muanfeng","nuanfeng"},
}) do
  local shortlist=mod._phrase_correct(pair[1])
  local reserve=shortlist.direction_reserve
  check(#shortlist<=5,"legacy shortlist remains bounded")
  check(reserve and reserve.py==pair[2],"reserve retains the one-key code")
  for _,item in ipairs(shortlist) do
    check(item.py~=reserve.py,"reserve is outside the legacy shortlist")
  end
end
check(not mod._phrase_correct("ganwan").direction_reserve,"exact code has no extra reserve")

print(string.format("CORRECTION_SIM_PASS assertions=%d", assertions))
