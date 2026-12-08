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
const method = name=>extract(name, ts.SyntaxKind.MethodDeclaration)
const methods = names=>names.map(method).join('\n')
const nativeHelpers=['nativeAncs','confirmNative','clearNativeEvidence','canRetainAncs','suspendVendor','abortLink','refreshAncsAuthorization','discoverySignature','discoverServicesBarrier','discoverCharacteristicsBarrier']
function production(names,context={}){
  return compile('class Session {\n'+methods(names)+'\n}\nSession.prototype',{
    setTimeout,clearTimeout,normalizeUuid:x=>String(x).toLowerCase(),
    updateLinkJournal:()=>{},logLine:()=>{},logError:()=>{},...context
  })
}
function state(proto,p,extra={}){
  const events=[]
  const session=Object.assign(Object.create(proto),{
    view:{module:'3506',phase:'DISCOVERING',connected:false,transportReady:false,protocolReady:false,ancsAuthorized:null,peripheralId:'registered'},
    peripheral:p,nativeConfirmed:false,linkAlive:true,linkEpoch:0,token:1,closing:false,
    characteristics:new Map(),subscriptions:new Set(),customNotifyHandlers:new Map(),last2DResponses:[],
    executor:{drain:async()=>{},reset:e=>events.push('reset:'+String(e))},
    rejectPending:e=>events.push('reject:'+String(e)),
    publish(v){Object.assign(this.view,v);events.push({...this.view})},
    isCurrent(token,p){return token===this.token&&(!p||p===this.peripheral)},
    assertLink(epoch,p){if(!this.linkAlive||epoch!==this.linkEpoch||p!==this.peripheral)throw Error('BLE link cancelled')},
    makeDisconnectSignal(){return this.disconnectSignal={promise:new Promise(r=>this.release=r),resolve:()=>this.release()}},
    ...extra
  })
  return {session,events}
}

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
  const read = production(['refreshAncsAuthorization','nativeAncs']).refreshAncsAuthorization
  const published = []
  const s = {peripheral:{ancsAuthorized:false}, nativeAncs:production(['nativeAncs']).nativeAncs, nativeConfirmed:true, linkAlive:false, view:{module:'3506',connected:true,ancsAuthorized:null},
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
  assert.match(extract('runGbdPersistent',ts.SyntaxKind.MethodDeclaration),/requiresANCS&&seen===0 \? await bleDeadline\(link\.waitCandidate\(seen\),"ANCS 授权连接",15000\)/)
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
  assert.deepEqual(calls,['pause'])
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
function loadNativeLink(){
  const linkSource=fs.readFileSync(path.join(root,'gbd200-native-link.ts'),'utf8')
  const js=ts.transpileModule(linkSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  const mod={exports:{}}
  new Function('exports','module',js)(mod.exports,mod)
  return mod.exports.GbdNativeLink
}
test('candidate generation is never connected until new GATT or native callback confirms it',async()=>{
  for(const flag of [false,undefined]){
    const Link=loadNativeLink(),l=new Link()
    assert.ok(l.initialPromiseResolved(flag,true))
    assert.equal(l.snapshot().phase,'verifying')
    assert.equal(await l.waitCandidate(),1)
    assert.equal(l.isConnectedGeneration(1),false)
    let ready=false;const confirmed=l.waitConnected().then(()=>{ready=true})
    await Promise.resolve();assert.equal(ready,false)
    assert.ok(l.confirmGatt(1));await confirmed
    assert.equal(l.snapshot().phase,'connected')
    assert.equal(l.snapshot().generation,1)
  }
  const Link=loadNativeLink(),l=new Link()
  l.initialPromiseResolved(false,true);l.disconnected(true,Error('loss'))
  assert.equal(l.confirmGatt(1),false)
  assert.equal(l.initialPromiseResolved(true,true),false)
  l.connected();assert.equal(await l.waitConnected(1),2)
})
test('unverified service cache does not confirm connection; fresh callback or changed cache does',async()=>{
  const proto=production(nativeHelpers)
  const wanted=[{uuid:'abc'}]
  for(const mode of ['unchanged','same-uuids-new-wrapper','null-callback','fresh-callback','changed','error','late-promise']){
    const p={id:'registered',isConnected:false,ancsAuthorized:true,services:mode==='changed'?[]:wanted,
      discoverServices(){
        if(mode==='same-uuids-new-wrapper')this.services=[{uuid:'abc'}]
        if(mode==='null-callback')this.onDiscoverServices(null,null)
        if(mode==='fresh-callback')this.onDiscoverServices(null,wanted)
        if(mode==='changed')this.services=wanted
        if(mode==='error')this.onDiscoverServices(Error('native fail'),null)
        if(mode==='late-promise'){this.onDiscoverServices(null,wanted);return new Promise(()=>{})}
        return Promise.resolve()
      }}
    const {session:s}=state(proto,p)
    const req=s.discoverServicesBarrier(p,['abc'],20)
    if(['fresh-callback','changed'].includes(mode))assert.equal((await req)[0].uuid,'abc')
    else await assert.rejects(req,mode==='error'?/native fail/:/发现服务超时/)
    assert.equal(s.nativeConfirmed,false)
    assert.equal(s.view.connected,false)
    assert.equal(p.onDiscoverServices,null)
  }
})
test('unverified characteristic cache cannot start writes; only this discovery can qualify it',async()=>{
  const proto=production(nativeHelpers,{CASIO:{READ_REQUEST_2C:'2c',ALL_FEATURES_2D:'2d'}})
  const chars=[{uuid:'2c'},{uuid:'2d'}]
  for(const mode of ['unchanged','fresh','changed','error']){
    const svc={characteristics:mode==='changed'?[]:chars}
    const p={isConnected:false,discoverCharacteristics(){
      if(mode==='fresh')this.onDiscoverCharacteristics(null,chars)
      if(mode==='changed')svc.characteristics=chars
      if(mode==='error')this.onDiscoverCharacteristics(Error('characteristic fail'),null)
      return Promise.resolve()
    }}
    const {session:s}=state(proto,p)
    const req=s.discoverCharacteristicsBarrier(p,svc,['2c','2d'],20)
    if(['fresh','changed'].includes(mode))assert.equal((await req).length,2)
    else await assert.rejects(req,mode==='error'?/characteristic fail/:/发现特征超时/)
  }
})
test('independently confirmed native true permits documented successful discovery and cached service wrappers',async()=>{
  const proto=production(nativeHelpers),p={isConnected:true,services:[{uuid:'abc'}],discoverServices:async()=>{}}
  const {session:s}=state(proto,p,{nativeConfirmed:true})
  assert.equal((await s.discoverServicesBarrier(p,['abc'],20))[0].uuid,'abc')
})
test('actual abortLink quarantines authorized vendor epoch, stops all vendor work, retains native signal and authorization',async()=>{
  const proto=production(nativeHelpers)
  for(const authorized of [true,false]){
    const p={isConnected:true,ancsAuthorized:authorized}
    const {session:s,events}=state(proto,p,{nativeConfirmed:true})
    Object.assign(s.view,{phase:'READY',connected:true,transportReady:true,protocolReady:true,ancsAuthorized:authorized})
    let nativeLost=false;s.makeDisconnectSignal();s.disconnectSignal.promise.then(()=>nativeLost=true)
    s.characteristics.set('2c',{});s.subscriptions.add('2d')
    s.abortLink(Error('vendor timeout'),0,p);await Promise.resolve()
    assert.equal(s.linkAlive,false);assert.equal(s.linkEpoch,1)
    assert.equal(s.view.transportReady,false);assert.equal(s.view.protocolReady,false)
    assert.equal(nativeLost,!authorized);assert.equal(s.view.connected,authorized)
    assert.equal(s.view.ancsAuthorized,authorized?true:null)
    if(authorized){
      assert.equal(s.view.phase,'FAILED');assert.equal(s.characteristics.size,0)
      assert.equal(s.subscriptions.size,0)
      assert.throws(()=>s.assertLink(0,p),/cancelled/)
      assert.equal(s.suspendVendor(Error('duplicate'),p),true)
      assert.equal(s.linkEpoch,1,'idempotent')
      p.ancsAuthorized=false;assert.equal(s.refreshAncsAuthorization(),false)
      assert.match(s.view.status,/ANCS 未授权/)
    }
    assert.ok(events.some(e=>typeof e==='string'&&e.includes('reject:')))
  }
})
test('native authorization property alone cannot preserve an unconfirmed handle',()=>{
  const proto=production(nativeHelpers),p={isConnected:false,ancsAuthorized:true}
  const {session:s}=state(proto,p)
  assert.equal(s.canRetainAncs(),false)
  assert.equal(s.refreshAncsAuthorization(),null)
  s.abortLink(Error('verification failed'),0,p)
  assert.equal(s.view.connected,false)
})
test('persistent real controller adopts existing native link, verifies tentative link and preserves authorized protocol abort',async()=>{
  const Link=loadNativeLink()
  for(const mode of ['adopted','fresh','stale','verify-failure','vendor-abort','ready-abort','native-failure']){
    const p={id:'registered',isConnected:mode==='adopted',ancsAuthorized:true}
    let submits=[],marks=0,ended=0,ready=0,entry=[],failureReported=false
    const proto=production([...nativeHelpers,'runGbdPersistent'],{
      GbdNativeLink:Link,samePeripheralId:(p,id)=>p.id===id,
      registry:{getWatch:()=>({peripheralId:'registered'})},
      Storage:{set:()=>true},SHARED_STORAGE:{},beginLinkJournal:()=>({}),
      BluetoothCentralManager:{connect:async(p,opts)=>{submits.push({...opts});if(mode==='fresh'||mode==='vendor-abort'||mode==='ready-abort')p.onConnected()}},
      bleDeadline:async(p)=>p,advertName:()=>'',wait:async()=>{}
    })
    let stop
    const {session:s,events}=state(proto,p,{
      async initializeConnectedLink(_token,_target,p,epoch){
        entry.push({native:this.nativeConfirmed,phase:this.persistentGbd.link.snapshot().phase,connected:this.view.connected})
        assert.equal(this.view.transportReady,false)
        if(mode==='verify-failure')throw Error('cached GATT rejected')
        if(mode==='native-failure'){p.onConnectFailed(Error('native failed'));throw Error('native failed')}
        if(mode==='stale'){
          assert.equal(this.nativeConfirmed,false)
          assert.ok(this.persistentGbd.link.confirmGatt(this.persistentGbd.link.snapshot().generation))
          this.confirmNative(p)
        }
        if(mode==='vendor-abort'){this.abortLink(Error('vendor timeout'),epoch,p);throw Error('vendor timeout')}
        this.publish({phase:'READY',transportReady:true,protocolReady:true})
        if(mode==='ready-abort')setTimeout(()=>this.abortLink(Error('later vendor timeout'),epoch,p),0)
        else {this.token++;this.release()}
      }
    })
    const run=s.runGbdPersistent(1,{module:'3506',family:'GBD-200'},p,null,true,()=>{},()=>marks++,()=>ended++,()=>ready++)
    if(['vendor-abort','ready-abort'].includes(mode)){
      for(let i=0;i<50&&s.view.phase!=='FAILED';i++)await new Promise(r=>setTimeout(r,1))
      assert.equal(s.view.phase,'FAILED')
      assert.equal(s.view.connected,true)
      assert.equal(s.view.ancsAuthorized,true)
      assert.equal(s.nativeConfirmed,true)
      assert.equal(s.linkAlive,false)
      let done=false;void run.then(()=>done=true,()=>done=true)
      await Promise.resolve();assert.equal(done,false,'must wait for actual native loss')
      p.onDisconnected(null,false)
      await assert.rejects(run,/原生连接已结束/)
      assert.equal(s.nativeConfirmed,false);assert.equal(s.view.connected,false)
      assert.equal(s.view.ancsAuthorized,null)
      assert.equal(ended,1)
    }else if(['verify-failure','native-failure'].includes(mode)){
      await assert.rejects(run,/cached GATT rejected|native failed/)
      assert.equal(marks,0);assert.equal(s.nativeConfirmed,false)
      assert.ok(!events.some(v=>v?.phase==='READY'))
    }else await run
    if(mode==='adopted')assert.equal(submits.length,0)
    else assert.deepEqual(submits,[{requiresANCS:true,enableAutoReconnect:true,notifyOnConnection:true,notifyOnDisconnection:true}])
    if(mode==='stale'||mode==='verify-failure'||mode==='native-failure')assert.equal(entry[0].phase,'verifying')
  }
})
test('close authorized session detaches JS without retiring native owner, explicit ordinary exit still retires',async()=>{
  const journal={attempt:'a',phase:'connected'}
  let saved=journal
  const calls=[]
  const proto=production([...nativeHelpers,'invalidateCurrent','detachAncsOnExit'],{
    bleDeadline:async(p)=>p,updateLinkJournal:(j,phase)=>{saved={...j,phase};calls.push('journal:'+phase)},
    findLinkJournal:()=>saved
  })
  for(const authorized of [true,false]){
    calls.length=0;saved=journal
    const p={id:'registered',isConnected:true,ancsAuthorized:authorized,onConnected:()=>{},onConnectFailed:()=>{},onDisconnected:()=>{}}
    const {session:s}=state(proto,p,{
      nativeConfirmed:true,currentLinkJournal:journal,closing:false,pendingTarget:null,
      cleanup:{recover:async()=>calls.push('recover')},
      persistentGbd:{peripheral:p,link:{cancel:()=>calls.push('cancelJS')}},
      stopScan:async()=>{},recoverResources:async()=>calls.push('drain'),
      retireLink:()=>calls.push('retireNative')
    })
    Object.assign(s.view,{connected:true,ancsAuthorized:authorized})
    const result=await s.detachAncsOnExit('close')
    if(authorized){
      assert.equal(result.retained,true);assert.equal(result.drained,true);assert.equal(result.journalRecorded,true)
      assert.ok(!calls.includes('retireNative'));assert.ok(calls.includes('cancelJS'))
      assert.equal(saved.phase,'retained');assert.equal(p.onConnected,null)
      assert.equal(s.nativeConfirmed,false);assert.equal(s.peripheral,null)
    }else{assert.equal(result,null);s.invalidateCurrent('ordinary close');assert.ok(calls.includes('retireNative'))}
  }
})
test('GBD background automatic and manual guards preserve user settings and block independent ownership in ANCS mode',async()=>{
  const context={clientClosing:false,registry:{getWatch:()=>({phoneNotifications:true})},
    session:{getState:()=>({module:'3506',connected:true,ancsAuthorized:true})},
    nativeAutoAllowed:()=>true,serializeNativeTask:async()=>{throw Error('unexpected task')}}
  const code=['gbdAncsMode','requireGbdBackgroundMode','prepareGbdBackgroundOnReady'].map(n=>extract(n,ts.SyntaxKind.FunctionDeclaration)).join('\n')
  const x=compile(code+'\n({gbdAncsMode,requireGbdBackgroundMode,prepareGbdBackgroundOnReady})',context)
  assert.equal(x.gbdAncsMode(),true);assert.throws(()=>x.requireGbdBackgroundMode(),/ANCS/)
  await x.prepareGbdBackgroundOnReady({module:'3506'})
})
test('actual nonpersistent controller preserves authorized link on vendor abort and still handles native disconnect',async()=>{
  for(const mode of ['stale','adopt','failure','reconnecting']){
    const p={id:'registered',isConnected:mode==='adopt',ancsAuthorized:true}
    let submits=[],retire=[]
    const proto=production([...nativeHelpers,'connectOnce','retireLink'],{
      BluetoothCentralManager:{connect:async(p,opts)=>{submits.push({...opts});if(mode==='failure')p.onConnectFailed(Error('native failure'))}},
      beginLinkJournal:()=>({attempt:'a'}),advertName:()=>'',wait:()=>new Promise(r=>setTimeout(r,1))
    })
    const {session:s}=state(proto,p,{cleanup:{retire:(p,pending,journal,requireCancel)=>retire.push(requireCancel)}})
    s.view.module='3516';s.makeDisconnectSignal()
    const req=s.connectOnce(1,{module:'3516',family:'DW-H5600'},p,null,0,true)
    if(mode==='failure'){await assert.rejects(req,/native failure|连接已取消/);assert.equal(s.nativeConfirmed,false);continue}
    await req
    if(mode==='adopt')assert.equal(submits.length,0)
    else{
      assert.deepEqual(submits,[{requiresANCS:true,enableAutoReconnect:false,notifyOnConnection:true,notifyOnDisconnection:true}])
      assert.equal(s.nativeConfirmed,false)
      assert.equal(s.view.connected,false)
      s.confirmNative(p)
    }
    Object.assign(s.view,{phase:'READY',transportReady:true,protocolReady:true})
    s.abortLink(Error('vendor timeout'),0,p)
    assert.equal(s.view.connected,true);assert.equal(s.view.ancsAuthorized,true)
    assert.equal(s.linkEpoch,1)
    let ended=false;s.disconnectSignal.promise.then(()=>ended=true)
    await Promise.resolve();assert.equal(ended,false)
    p.onDisconnected(null,mode==='reconnecting')
    await Promise.resolve();assert.equal(ended,true)
    assert.equal(s.nativeConfirmed,false);assert.equal(s.view.connected,false)
    assert.equal(s.view.ancsAuthorized,null)
    p.isConnected=false
    s.retireLink(p)
    assert.equal(retire[0],mode==='reconnecting')
  }
})
test('actual nativeIO deadline and requestFeature timeout invalidate only vendor epoch on authorized connection',async()=>{
  class BleDeadlineError extends Error{}
  const bounded=async(p,label,ms)=>{
    let t
    try{return await Promise.race([p,new Promise((_,reject)=>{t=setTimeout(()=>reject(new BleDeadlineError(label)),ms)})])}
    finally{clearTimeout(t)}
  }
  const proto=production([...nativeHelpers,'nativeIO','onTransportAbort','rejectPending','requestFeature','getCharacteristic'],{
    bleDeadline:bounded,BleDeadlineError,Data:{fromIntArray:x=>x},
    CASIO:{READ_REQUEST_2C:'2c',ALL_FEATURES_2D:'2d'},
    hasProperty:(c,n)=>c.properties.includes(n),bytesToHex:()=>'',normalizeFeatureResponse:x=>x
  })
  for(const mode of ['nativeIO','feature']){
    const p={isConnected:true,ancsAuthorized:true,writeValue:async()=>{}}
    const {session:s}=state(proto,p,{
      nativeConfirmed:true,transportAborts:new Set(),pendingFeatureRequests:[],responseWaiters:[],
      rejectPending:proto.rejectPending,subscribe:async()=>{},writeNative:async(fn)=>fn()
    })
    Object.assign(s.view,{phase:'READY',connected:true,transportReady:true,protocolReady:true,ancsAuthorized:true})
    s.characteristics.set('2c',{properties:['write']})
    let ended=false;s.makeDisconnectSignal();s.disconnectSignal.promise.then(()=>ended=true)
    if(mode==='nativeIO')await assert.rejects(s.nativeIO(()=>new Promise(()=>{}),'native request',10))
    else await assert.rejects(s.requestFeature([1],'GBD-200 feature',10),/timeout/)
    assert.equal(s.view.connected,true);assert.equal(s.view.ancsAuthorized,true)
    assert.equal(s.view.transportReady,false);assert.equal(s.linkAlive,false)
    assert.equal(s.pendingFeatureRequests.length,0);assert.equal(s.transportAborts.size,0)
    assert.equal(ended,false)
  }
})
test('reopen retained stale SDK handle requires new proof before adopting, otherwise verified cancellation precedes connect',async()=>{
  for(const mode of ['fresh','cached','cancelled']){
    const p={id:'registered',isConnected:false,ancsAuthorized:true,services:[{uuid:'abc'}],
      discoverServices(){
        if(mode==='fresh')this.onDiscoverServices(null,this.services)
        return Promise.resolve()
      }}
    const calls=[]
    const proto=production([...nativeHelpers,'runLoop'],{
      findLinkJournal:()=>({phase:'retained',run:'old'}),LINK_RUN_ID:'new',
      registry:{getWatch:()=>({gbd200Enrolled:true,phoneNotifications:true})},
      bleDeadline:async(p)=>p,GbdPeripheralNotFound:class extends Error{},
      gbdGattRecoveryDelay:()=>null
    })
    const {session:s}=state(proto,null,{
      recoverResources:async()=>{},locatePeripheral:async()=>({direct:true,peripheral:p,adv:null}),
      cleanup:{retire:()=>calls.push('cancel-old'),recover:async()=>calls.push('released')},
      discoverServicesBarrier:async(p,ids)=>{const v=await proto.discoverServicesBarrier.call(s,p,ids,20);return v},
      runGbdPersistent:async(_t,_target,_p,_adv,ancs,_stage,_connected,_ended,_ready,verified)=>calls.push(['connect-or-adopt',ancs,verified])
    })
    if(mode==='cancelled')setTimeout(()=>s.token++,1)
    await s.runLoop(1,{module:'3506'},true)
    if(mode==='fresh')assert.deepEqual(calls,[['connect-or-adopt',true,true]])
    else if(mode==='cached')assert.deepEqual(calls,['cancel-old','released',['connect-or-adopt',true,false]])
    else assert.deepEqual(calls,[])
  }
})
test('authorized background reconcile pauses a competing owner once, never releases foreground',async()=>{
  const calls=[]
  let view={module:'3506',connected:true,ancsAuthorized:true,peripheralId:'registered'}
  const code='let gbdAncsPauseId=null;'+extract('reconcileAuthorizedGbdOwner',ts.SyntaxKind.FunctionDeclaration)+';reconcileAuthorizedGbdOwner'
  const run=compile(code,{
    clientClosing:false,session:{getState:()=>({...view})},
    serializeNativeTask:async(fn)=>fn(),sameRegisteredId:(a,b)=>a===b,
    listGbdNativeTasks:async()=>[{id:'task',enabled:true}],pauseNativeLocked:async()=>calls.push('pause'),
    recordNativeHandoff:()=>{},logError:()=>{}
  })
  run();run();await new Promise(r=>setTimeout(r,0));assert.deepEqual(calls,['pause'])
  view={...view,connected:false};run()
  view={...view,connected:true};run();await new Promise(r=>setTimeout(r,0));assert.deepEqual(calls,['pause','pause'])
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
