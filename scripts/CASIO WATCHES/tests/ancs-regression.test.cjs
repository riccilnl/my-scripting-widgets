const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require(process.env.TYPESCRIPT_MODULE || 'typescript')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'index.tsx'), 'utf8')
const ast = ts.createSourceFile('index.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
function extract(name, kind) {
  let matches = []
  function visit(node) {
    if (node.kind === kind && node.name?.getText(ast) === name) matches.push(node)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(matches.length, 1, name)
  return matches[0].getText(ast)
}
function compile(code, context) {
  const result = ts.transpileModule(code, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React},
    reportDiagnostics: true
  })
  assert.deepEqual(result.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), [])
  return vm.runInNewContext(result.outputText, context)
}
const reconnect = extract('reconnectForAncs', ts.SyntaxKind.FunctionDeclaration)
const refresh = extract('refreshAncsAuthorization', ts.SyntaxKind.MethodDeclaration)
function harness({failPause = false, failRelease = false, changed = false, closing = false} = {}) {
  const trace = []
  const watch = {peripheralId: 'registered', phoneNotifications: true}
  let active = true
  const context = {
    clientClosing: closing,
    registry: {getWatch: () => ({...watch})},
    serializeNativeTask: async fn => {trace.push('serialized'); return fn()},
    pauseNativeLocked: async () => {trace.push('pause'); if(failPause) throw Error('pause failed')},
    releaseForegroundLocked: async () => {
      trace.push('release')
      if(failRelease) throw Error('release failed')
      active = false
      if(changed) watch.peripheralId = 'changed'
    },
    sameRegisteredId: (a,b) => a === b,
    nativePrepareAttempted: {delete: id => trace.push('rearm:' + id)},
    recordNativeHandoff: () => trace.push('handoff'),
    session: {connectTarget: t => {assert.equal(active, false); trace.push('connect:' + t.module + ':' + watch.phoneNotifications)}}
  }
  return {run: compile(reconnect + '\nreconnectForAncs', context), trace, watch}
}
test('ANCS explicit reconnect retires the native owner before submitting new GBD request', async () => {
  const h = harness()
  await h.run({module:'3506'})
  assert.deepEqual(h.trace, ['serialized','pause','release','rearm:registered','handoff','connect:3506:true'])
})
test('disabling request also submits a fresh connection, does not claim revocation', async () => {
  const h = harness(); h.watch.phoneNotifications = false
  await h.run({module:'3516'})
  assert.deepEqual(h.trace, ['serialized','pause','release','handoff','connect:3516:false'])
})
for (const [label, opts] of [['pause failure',{failPause:true}],['release failure',{failRelease:true}],['changed identity',{changed:true}],['closing',{closing:true}]]) {
  test(label + ' cannot submit a second BLE owner', async () => {
    const h = harness(opts)
    await assert.rejects(h.run({module:'3506'}))
    assert.ok(!h.trace.some(x=>x.startsWith('connect:')))
  })
}
test('authorization reads native boolean independently of RSSI, preserves unknown and ignores other device', () => {
  const read = compile('class Session {' + refresh + '}\nSession.prototype.refreshAncsAuthorization', {})
  const published = []
  const s = {peripheral:{ancsAuthorized:false}, linkAlive:true, view:{module:'3506',connected:true,ancsAuthorized:null},
    publish(p){published.push(p.ancsAuthorized);Object.assign(this.view,p)}}
  assert.equal(read.call(s,'3506'),false)
  s.peripheral.ancsAuthorized = true
  assert.equal(read.call(s,'3506'),true)
  assert.equal(read.call(s,'3506'),true)
  assert.equal(read.call(s,'3516'),null)
  s.peripheral.ancsAuthorized = 'true'
  assert.equal(read.call(s,'3506'),null)
  s.view.connected = false
  s.peripheral.ancsAuthorized = true
  assert.equal(read.call(s,'3506'),null)
  assert.deepEqual(published,[false,true,null])
})
test('both native connection paths submit stored ANCS request; UI uses explicit reconnect', () => {
  assert.match(source,/const requiresANCS=registry\.getWatch\(target\.module\)\.phoneNotifications/)
  assert.match(source,/BluetoothCentralManager\.connect\(p,\{requiresANCS,enableAutoReconnect:true/)
  assert.match(source,/const requireAncs = registry\.getWatch\(target\.module\)\.phoneNotifications/)
  assert.match(source,/requiresANCS: requireAncs,/)
  assert.match(extract('NotificationsView',ts.SyntaxKind.FunctionDeclaration),/await reconnectForAncs\(target\)/)
})
test('all script TS and TSX files transpile without syntax diagnostics', () => {
  for (const name of fs.readdirSync(root).filter(n=>/\.tsx?$/.test(n))) {
    const result = ts.transpileModule(fs.readFileSync(path.join(root,name),'utf8'),{
      fileName:name,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React},
      reportDiagnostics:true
    })
    assert.deepEqual(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n')),[],name)
  }
})
test('existing native link, protocol and background regression suite', async () => {
  const modules = new Map()
  function load(name) {
    if(modules.has(name)) return modules.get(name).exports
    const code = fs.readFileSync(path.join(root,name+'.ts'),'utf8')
    const js = ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
    const mod={exports:{}}
    modules.set(name,mod)
    new Function('require','exports','module',js)(n=>load(n.replace(/^\.\//,'')),mod.exports,mod)
    return mod.exports
  }
  const result = await load('gbd200-background-tests').runGbdBackgroundTests()
  assert.equal(result.failed,0,JSON.stringify(result.failures))
  console.log('GBD_BACKGROUND_REGRESSION',result.passed,'passed')
})
