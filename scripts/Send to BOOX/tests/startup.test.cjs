const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const source = fs.readFileSync(path.join(__dirname, "..", "index.tsx"), "utf8")
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "script.json"), "utf8"))
const backend = fs.readFileSync(path.join(__dirname, "..", "boox.ts"), "utf8")

test("startup has three nonempty tabs with ordinary presentation", () => {
  assert.match(source, /<TabView selection=\{selection\}>/)
  assert.deepEqual([...source.matchAll(/<Tab title="([^"]+)"[^>]*value=\{(\d+)\}/g)].map(match => match[1]), ["首页", "云盘", "设置"])
  assert.doesNotMatch(source, /tabPlacement="pinned"|overFullScreen/)
  assert.match(source, /<Button title="关闭" systemImage="xmark" action=\{dismiss\}/)
  assert.match(source, /element: <App \/>/)
})

test("manifest retains sharing and stable update subscription", () => {
  assert.equal(manifest.entry, "index.tsx")
  assert.equal(manifest.author.name, "Ricci")
  assert.deepEqual(manifest.intentInputTypes, ["File URLs"])
  assert.equal(manifest.remoteResource.autoUpdateInterval, 3600)
  assert.equal(manifest.remoteResource.url, "https://raw.githubusercontent.com/riccilnl/my-scripting-widgets/refs/heads/main/Send%20to%20BOOX.scripting")
})

test("home shows recent status and direct login", () => {
  assert.match(source, /onAppear=\{refreshHistory\}/)
  assert.match(source, /setPending\(loadPendingHistory\(\)\)/)
  assert.match(source, /retryPendingSend\(item\.recoveryId/)
  assert.match(source, /重试发送/)
  assert.match(source, /checkmark\.circle\.fill/)
  assert.match(source, /exclamationmark\.circle\.fill/)
  assert.match(source, /<HomeView session=\{session\} onRequestLogin=\{\(\) => selection\.setValue\(2\)\}/)
})

test("region switching confirms before clearing credentials", () => {
  const x = source.slice(source.indexOf("const changeRegion ="), source.indexOf("const sendCode ="))
  assert.match(x, /await Dialog\.confirm/)
  assert.match(x, /if \(!confirmed\) return/)
  assert.ok(x.indexOf("await Dialog.confirm") < x.indexOf("clearSession()"))
  assert.match(source, /登录信息保存在本设备的 iOS 钥匙串/)
})

test("cloud keeps 0.1.16 search layout and only one display list", () => {
  const cloud = source.slice(source.indexOf("function CloudView("), source.indexOf("function SettingsView("))
  assert.match(cloud, /navigationTitle="云盘"/)
  assert.match(cloud, /<ToolbarItem placement="topBarTrailing">/)
  assert.match(cloud, /title="刷新"/)
  assert.match(cloud, /title="搜索"/)
  assert.match(cloud, /setSearchStage\("searching"\)/)
  assert.match(cloud, /setSearchResults\(searchCloudBooks\(state\.books, term\)\)/)
  assert.match(cloud, /searchStage === "results" \? searchResults : items/)
  assert.doesNotMatch(cloud, /推送列表 ·|已加载50\/50|scanRemaining|loadMore|onAppear=\{\(\) => \{ void loadMore/)
  assert.doesNotMatch(cloud, /setScanning|setHasMore|setScanError|loadingMore/)
  assert.doesNotMatch(cloud, /listPushBooksPage/)
})

test("v0.1.13 ordering baseline: fetch entire list and update visible books once", () => {
  const cloud = source.slice(source.indexOf("function CloudView("), source.indexOf("function SettingsView("))
  const refresh = cloud.slice(cloud.indexOf("const refresh = async"), cloud.indexOf("const runSearch = async"))
  assert.match(refresh, /const books = await listPushBooks\(\(\) => \{/)
  assert.match(refresh, /state\.books = sortBooksLatest\(/)
  assert.equal([...refresh.matchAll(/setItems\(state\.books\)/g)].length, 1)
  assert.doesNotMatch(refresh, /while\s*\(|for\s*\(|setItems\(\(current\)/)
  assert.match(backend, /export async function listPushBooks\(/)
  assert.match(backend, /limit=10000&style=main_only/)
  assert.match(backend, /return sortBooksLatest\(\[\.\.\.byId\.values\(\)\]\)/)
  assert.match(backend, /readWithCloudRecovery/)
  assert.doesNotMatch(backend, /listPushBooksPage|BOOX_PUSH_PAGE_SIZE/)
})

test("home large send button and cloud toolbar survive simplification", () => {
  const home = source.slice(source.indexOf("function HomeView("), source.indexOf("function CloudView("))
  assert.match(home, /title="添加图书并发送"/)
  assert.match(home, /frame=\{\{ maxWidth: "infinity", minHeight: 138 \}\}/)
  assert.match(home, /buttonStyle="borderedProminent"/)
  assert.match(home, /action=\{chooseAndSend\}/)
})

test("search waits for full snapshot without duplicating the list", () => {
  const cloud = source.slice(source.indexOf("function CloudView("), source.indexOf("function SettingsView("))
  assert.match(cloud, /if \(state\.loading\) await state\.loading/)
  assert.match(cloud, /setSearchStage\("results"\)/)
  assert.match(cloud, /setSearchStage\("error"\)/)
  assert.match(cloud, /searchStage === "searching" \? \(/)
  assert.match(cloud, /searchStage === "error" \? \(/)
  assert.doesNotMatch(cloud, /items\.filter\(\(item\) => item\.name/)
})

test("generation guard discards stale response; refresh preserves safe writes", () => {
  const cloud = source.slice(source.indexOf("function CloudView("), source.indexOf("function SettingsView("))
  assert.match(cloud, /const generation = \+\+state\.generation/)
  assert.match(cloud, /if \(state\.generation !== generation\) return/)
  assert.match(cloud, /(?:state|snapshot\.current)\.deletedIds\.add\(item\.id\)/)
  assert.match(cloud, /snapshot\.current\.books = snapshot\.current\.books\.filter/)
  assert.match(cloud, /repushPushBook\(item\)/)
  assert.match(cloud, /deletePushBook\(item\)/)
  assert.match(backend, /"\/api\/1\/users\/me"/)
})

test("send recovery executes production logic with isolated network and persistent mock Keychain", async () => {
  const vm = require("node:vm")
  const crypto = require("node:crypto")
  const { stripTypeScriptTypes } = require("node:module")
  const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8")
  const clean = code => code.replace(/^import[^\n]*\n/gm, "").replace(/^export\s+/gm, "")
  const code = stripTypeScriptTypes([
    clean(read("cloud-recovery.ts")), clean(read("share-result.ts")),
    clean(read("boox.ts")), read("tests/send-recovery.fixture.ts"),
  ].join("\n"), { mode: "strip" })
  const journal = new Map()
  const storage = new Map()
  function run() {
    return new Promise((resolve, reject) => {
      try {
        vm.runInNewContext(code, {
          Script: { exit: text => resolve(JSON.parse(text)) },
          Data: { fromRawString: value => Buffer.from(value) },
          Crypto: {
            md5: value => ({ toHexString: () => crypto.createHash("md5").update(value).digest("hex") }),
            hmacSHA1: (value, secret) => ({ toBase64String: () => crypto.createHmac("sha1", secret).update(value).digest("base64") }),
          },
          UUID: { string: () => crypto.randomUUID() },
          Storage: { get: key => storage.get(key) ?? null, set: (key, value) => { storage.set(key,value); return true } },
          Keychain: {
            keys: () => [...journal.keys()].map(key => "scoped:" + key),
            get: key => journal.get(key) ?? null,
            set: (key, value) => { journal.set(key, value); return true },
            remove: key => journal.delete(key),
          },
        }, { filename: "send-recovery.fixture.js", timeout: 10000 })
      } catch (error) { reject(error) }
    })
  }
  const first = await run()
  assert.equal(first.error, undefined, JSON.stringify(first))
  assert.equal(first.total, 24)
  const resumed = await run()
  assert.equal(resumed.error, undefined, JSON.stringify(resumed))
  assert.deepEqual(resumed.passed, ["cross-runtime resume no upload"])
})
