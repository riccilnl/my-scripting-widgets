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
-- Adjacent-key typo inside a segmentable spelling: wo|fa|ci|an decodes as
-- a plausible sentence, so the correction must also carry first-page
-- quality, not just be yielded.
check(texts(run("wofacian"))[1] == "我发现", "wofacian -> 我发现 first")
check(run("wofacian")[1].quality > -1.0, "wofacian correction quality on first page")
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

print(string.format("CORRECTION_SIM_PASS assertions=%d", assertions))
