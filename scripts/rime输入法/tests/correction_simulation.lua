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
print(string.format("CORRECTION_SIM_PASS assertions=%d", assertions))
