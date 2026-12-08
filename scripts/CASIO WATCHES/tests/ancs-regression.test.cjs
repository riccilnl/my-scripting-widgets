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
    session: {currentTarget:()=>null, refreshAncsAuthorization:()=>null, connectTarget: (t, requestAncs) => {assert.equal(active, false); trace.push('connect:' + t.module + ':' + requestAncs)}}
  }
  return {run: compile(reconnect + '\nreconnectForAncs', context), trace, watch}
}
test('ANCS explicit reconnect retires the native owner before submitting new GBD request', async () => {
  const h = harness()
  await h.run({module:'3506'},true)
  assert.deepEqual(h.trace, ['serialized','pause','release','rearm:registered','handoff','connect:3506:true'])
})
test('disabling request also submits a fresh connection, does not claim revocation', async () => {
  const h = harness(); h.watch.phoneNotifications = false
  await h.run({module:'3516'},false)
  assert.deepEqual(h.trace, ['serialized','pause','release','handoff','connect:3516:false'])
})
for (const [label, opts] of [['pause failure',{failPause:true}],['release failure',{failRelease:true}],['changed identity',{changed:true}],['closing',{closing:true}]]) {
  test(label + ' cannot submit a second BLE owner', async () => {
    const h = harness(opts)
    await assert.rejects(h.run({module:'3506'},true))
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
test('native ANCS paths reuse saved opt-in, Hey3S flags and GATT verification', () => {
  assert.match(extract('connectTarget',ts.SyntaxKind.MethodDeclaration),/requestAncs = registry\.getWatch\(target\.module\)\.phoneNotifications/)
  assert.match(extract('launchPendingWhenSafe',ts.SyntaxKind.MethodDeclaration),/runLoop\(token, target, requestAncs\)/)
  assert.match(extract('runLoop',ts.SyntaxKind.MethodDeclaration),/ancsAttempt = requestAncs && registry\.getWatch\(target\.module\)\.phoneNotifications/)
  assert.match(source,/BluetoothCentralManager\.connect\(p,\{requiresANCS,enableAutoReconnect:true/)
  assert.match(source,/requiresANCS: requireAncs,/)
  assert.match(source,/notifyOnConnection:requiresANCS,notifyOnDisconnection:requiresANCS/)
  assert.match(source,/initialPromiseResolved\(p\.isConnected,true\)/)
  assert.match(source,/adopting already connected peripheral/)
  assert.match(source,/复用已连接的登记设备；不重复 connect/)
  assert.match(extract('runGbdPersistent',ts.SyntaxKind.MethodDeclaration),/requiresANCS&&seen===0 \? await bleDeadline\(link\.waitConnected\(seen\),"ANCS 授权连接",15000\)/)
  assert.match(extract('NotificationsView',ts.SyntaxKind.FunctionDeclaration),/await reconnectForAncs\(target, true\)/)
})
test('normal connectTarget uses stored preference and explicit ordinary override',()=>{
  const fn=extract('connectTarget',ts.SyntaxKind.MethodDeclaration)
  for(const [saved,explicit,want] of [[true,undefined,true],[false,undefined,false],[true,false,false]]) {
    const run=compile('class Session {'+fn+'}\nSession.prototype.connectTarget',{
      registry:{getWatch:()=>({phoneNotifications:saved})},Storage:{set:()=>true},SHARED_STORAGE:{}
    })
    const s={closing:false,currentTarget:()=>null,invalidateCurrent:()=>{},publish:()=>{},launchPendingWhenSafe:()=>{}}
    run.call(s,{module:'3506',family:'GBD-200'},explicit)
    assert.equal(s.pendingAncsRequest,want)
  }
})
test('authorized session is not disconnected for repeated ANCS request',async()=>{
  const calls=[]
  const run=compile(reconnect+'\nreconnectForAncs',{
    clientClosing:false,registry:{getWatch:()=>({peripheralId:'registered',phoneNotifications:true})},
    serializeNativeTask:async fn=>fn(),
    session:{currentTarget:()=>({module:'3506'}),refreshAncsAuthorization:()=>true},
    pauseNativeLocked:async()=>calls.push('pause'),releaseForegroundLocked:async()=>calls.push('release')
  })
  await run({module:'3506'},true)
  assert.deepEqual(calls,[])
})
function loopHarness({failed = false, cleanupFailed = false, cancelled = false, alreadyConnected = false, preference = true} = {}) {
  const calls = []
  let current = true
  const loop = extract('runLoop',ts.SyntaxKind.MethodDeclaration)
  const context = {
    registry:{getWatch:()=>({phoneNotifications:preference,gbd200Enrolled:true})},
    findLinkJournal:()=>null,
    logLine:()=>{},logError:()=>{},
    GbdPeripheralNotFound:class extends Error{},
    gbdGattRecoveryDelay:()=>null
  }
  const run = compile('class Session {'+loop+'}\nSession.prototype.runLoop',context)
  const session = {
    isCurrent:()=>current,
    recoverResources:async()=>{},
    locatePeripheral:async()=>({direct:false,peripheral:{},adv:{}}),
    publish:()=>{},
    runGbdPersistent:async(_token,_target,_p,_adv,ancs,stage,markConnected)=>{
      calls.push(ancs)
      stage("等待原生 BLE 连接")
      if(failed && calls.length===1) {
        if(alreadyConnected)markConnected()
        if(cancelled)current=false
        throw Error('connection failed')
      }
    },
    resetTransport:async()=>{calls.push('released');if(cleanupFailed)throw Error('cleanup unconfirmed')}
  }
  return {calls,run:request=>run.call(session,1,{module:'3506'},request)}
}
test('explicit ordinary fallback cannot force ANCS again',async()=>{
  const h=loopHarness();await h.run(false);assert.deepEqual(h.calls,[false])
})
test('explicit ANCS attempt may connect; no redundant fallback on success',async()=>{
  const h=loopHarness();await h.run(true);assert.deepEqual(h.calls,[true])
})
test('explicit failed ANCS attempt falls back once after verified release',async()=>{
  const h=loopHarness({failed:true});await h.run(true);assert.deepEqual(h.calls,[true,'released',false])
})
test('no fallback if release fails, user cancels or link already connected',async()=>{
  for(const [opts,trace] of [
    [{failed:true,cleanupFailed:true},[true,'released']],
    [{failed:true,cancelled:true},[true]],
    [{failed:true,alreadyConnected:true},[true,'released']]
  ]) {
    const h=loopHarness(opts);await h.run(true);assert.deepEqual(h.calls,trace)
  }
})
test('explicit request with preference disabled does not force ANCS',async()=>{
  const h=loopHarness({preference:false});await h.run(true);assert.deepEqual(h.calls,[false])
})
test('persistent production path adopts an existing connection and verifies resolved stale SDK state',async()=>{
  const linkSource=fs.readFileSync(path.join(root,'gbd200-native-link.ts'),'utf8')
  const js=ts.transpileModule(linkSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  const mod={exports:{}}
  new Function('exports','module',js)(mod.exports,mod)
  const fn=extract('runGbdPersistent',ts.SyntaxKind.MethodDeclaration)
  for(const [initiallyConnected,authorized,failOem] of [[true,true,false],[false,true,false],[false,true,true]]) {
    let active=true,release,submitted=[],observed=[],views=[]
    const p={id:'registered',isConnected:initiallyConnected,ancsAuthorized:authorized}
    const run=compile('class Session {'+fn+'}\nSession.prototype.runGbdPersistent',{
      GbdNativeLink:mod.exports.GbdNativeLink,
      samePeripheralId:(p,id)=>p.id===id,
      registry:{getWatch:()=>({peripheralId:'registered'})},
      logLine:()=>{},logError:()=>{},Storage:{set:()=>true},SHARED_STORAGE:{},
      beginLinkJournal:()=>({}),updateLinkJournal:()=>{},
      BluetoothCentralManager:{connect:async(p,options)=>{submitted.push({...options})}},
      bleDeadline:async(p)=>p,advertName:()=>'',wait:async()=>{}
    })
    const session={
      view:{connected:false,transportReady:false,protocolReady:false},
      linkEpoch:0,isCurrent:()=>active,executor:{drain:async()=>{}},
      publish(v){Object.assign(this.view,v);views.push({...this.view});if(v.phase==="FAILED"){active=false;release()}},
      makeDisconnectSignal(){return {promise:new Promise(r=>release=r),resolve:()=>release()}},
      refreshAncsAuthorization:()=>authorized,
      async initializeConnectedLink(){
        observed.push(this.view.connected)
        // The native accept / resolved Promise is not GATT READY.
        assert.equal(this.view.transportReady,false)
        this.publish({connected:true})
        if(failOem)throw Error('vendor service failed')
        this.publish({phase:'READY',transportReady:true,protocolReady:true})
        active=false;release()
      }
    }
    await run.call(session,1,{module:'3506',family:'GBD-200'},p,null,true,()=>{},()=>{},()=>{},()=>{})
    assert.deepEqual(observed,[initiallyConnected])
    if(initiallyConnected)assert.equal(submitted.length,0)
    else assert.deepEqual(submitted,[{requiresANCS:true,enableAutoReconnect:true,notifyOnConnection:true,notifyOnDisconnection:true}])
    if(failOem){
      assert.ok(views.some(v=>v.phase==='FAILED'&&v.connected&&v.ancsAuthorized===true&&!v.transportReady&&!v.protocolReady))
      assert.ok(!views.some(v=>v.phase==='READY'))
    }
  }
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
