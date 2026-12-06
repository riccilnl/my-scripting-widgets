

declare function fetch(url: string, init?: any): Promise<any>

const googleTextCache = new Map<string, string>()
const GOOGLE_FALLBACK_KEY = ""
const GOOGLE_KEY_SCRIPT = "https://translate.googleapis.com/_/translate_http/_/js/k=translate_http.tr.en_US.YusFYy3P_ro.O/am=AAg/d=1/exm=el_conf/ed=1/rs=" + "AN8SPfq1Hb8iJRleQqQc8zhdzXmF9E56eQ/m=el_main"
let googleApiKey = GOOGLE_FALLBACK_KEY
let googleApiKeyAt = Date.now()

async function getGoogleApiKey(force = false) {
  if (!force && googleApiKey && Date.now() - googleApiKeyAt < 20 * 60 * 1000) return googleApiKey
  try {
    const response = await fetch(GOOGLE_KEY_SCRIPT)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const source = await response.text()
    googleApiKey = source.match(/["']x-goog-api-key["']\s*:\s*["'](\w{39})["']/i)?.[1] || GOOGLE_FALLBACK_KEY
  } catch {
    googleApiKey = GOOGLE_FALLBACK_KEY
  }
  googleApiKeyAt = Date.now()
  return googleApiKey
}

async function requestGoogleHtml(texts: string[], retry = true): Promise<string[]> {
  const key = await getGoogleApiKey()
  if (!key) throw new Error("Google 翻译初始化失败，请使用系统翻译")
  const response = await fetch("https://translate-pa.googleapis.com/v1/translateHtml", {
    method: "POST",
    headers: { "Content-Type": "application/application/json+protobuf", "X-goog-api-key": key },
    body: JSON.stringify([[texts, "auto", "zh-CN"], "te"]),
  })
  if (!response.ok) {
    if (retry && [401, 403].includes(response.status)) {
      await getGoogleApiKey(true)
      return requestGoogleHtml(texts, false)
    }
    throw new Error(`Google 翻译请求失败（HTTP ${response.status}）`)
  }
  const payload = await response.json()
  const translated = payload?.[0]
  if (!Array.isArray(translated) || translated.length !== texts.length || translated.some(value => typeof value !== "string")) {
    throw new Error("Google 翻译返回格式不兼容")
  }
  return translated
}

export async function translateWithGoogle(texts: string[]): Promise<string[]> {
  const results = new Array<string>(texts.length)
  const missing: Array<{ index: number; text: string }> = []
  texts.forEach((text, index) => {
    const cached = googleTextCache.get(text)
    if (cached !== undefined) results[index] = cached
    else missing.push({ index, text })
  })
  const batches: Array<typeof missing> = []
  let current: typeof missing = []
  let chars = 0
  for (const item of missing) {
    if (current.length && chars + item.text.length > 2_000) {
      batches.push(current)
      current = []
      chars = 0
    }
    current.push(item)
    chars += item.text.length
  }
  if (current.length) batches.push(current)
  let next = 0
  async function worker() {
    while (next < batches.length) {
      const batch = batches[next++]
      const translated = await requestGoogleHtml(batch.map(item => item.text))
      batch.forEach((item, index) => {
        results[item.index] = translated[index]
        googleTextCache.set(item.text, translated[index])
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, batches.length) }, () => worker()))
  while (googleTextCache.size > 600) googleTextCache.delete(googleTextCache.keys().next().value!)
  return results
}
export async function translateResilient(translator: Translation, texts: string[], retry = 0): Promise<string[]> {
  if (!texts.length) return []
  try {
    const result = await translator.translateBatch({ texts, target: "zh" })
    if (!Array.isArray(result) || result.length !== texts.length || result.some(value => typeof value !== "string")) throw new Error("系统翻译返回格式不完整")
    return result
  } catch (error) {
    const message = String((error as any)?.message ?? error)
    if (!/cancel|cancellation/i.test(message)) throw error
    if (texts.length === 1) {
      if (retry >= 2) throw new Error("系统翻译已取消，请重试")
      await new Promise<void>(resolve => setTimeout(() => resolve(), 180 * (retry + 1)))
      return translateResilient(translator, texts, retry + 1)
    }
    const middle = Math.ceil(texts.length / 2)
    const left = await translateResilient(translator, texts.slice(0, middle))
    const right = await translateResilient(translator, texts.slice(middle))
    return [...left, ...right]
  }
}
