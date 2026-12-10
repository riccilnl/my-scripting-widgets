// Host-side regression. Exercises actual TSX action callbacks and hook state
// using a minimal mock of the native Scripting bridge, not an iPhone hit-test.
const test=require("node:test"),assert=require("node:assert/strict")
const Module=require("node:module"),path=require("node:path")
test("navigation remains callable during history synchronization and after history arrives",async()=>{
 const bundle=process.env.CLOUD_CLIP_UI_BUNDLE
 assert.ok(bundle,"Set CLOUD_CLIP_UI_BUNDLE to an esbuild CommonJS bundle of index.tsx")
 const slots=[],effects=[],sockets=[],native={dismiss:0,minimize:0};let cursor=0,app,dirty=true,tree,serviceAvailable=true,stallHealth=false,clipboardReads=0,clipboardWrites=[],favoriteWrites=[],fixtureFavorites=[],clipboardValue="should-never-auto-fill",clipboardURL;const sceneListeners=new Set()
 let rowBuilds=0;
 const node=(type,props,...children)=>{if(type==="HStack"&&props?.listRowInsets&&(props.leadingSwipeActions||props.trailingSwipeActions))rowBuilds++;return {type,props:{...props,children:children.length?children:props?.children||[]}}}
 global.React={createElement:node,Fragment:"Fragment"}
 global.FileManager={appGroupDocumentsDirectory:"/fixture",isLink:async()=>false,exists:async()=>false}
 global.Keychain={get:()=>JSON.stringify({base:"http://fixture.invalid",key:"",room:"default"}),set:()=>true}
 global.Pasteboard={get changeCount(){clipboardReads++;return Promise.resolve(0)},getString:async()=>{clipboardReads++;return clipboardValue},getURL:async()=>{clipboardReads++;return clipboardURL},setString:async(value)=>{clipboardWrites.push(value)}}
 global.Dialog={confirm:async()=>false,alert:async()=>{}}
 const catalog={spaces:[{id:"default",name:"默认空间",pinned:false,order:0},{id:"s2",name:"开发",pinned:false,order:1}],canManage:true}
 global.fetch=async(url,options)=>{
 const pathname=new URL(url).pathname;
 if(pathname==="/favorite"&&options.method==="POST"){const body=JSON.parse(options.body);favoriteWrites.push(body);const f={id:"favorite-"+body.id,createTime:1700000100,data:{id:body.id,room:body.room,type:"text",timestamp:1700000000+body.id-1,content:"fixture-"+body.id}};fixtureFavorites=[f,...fixtureFavorites];return {status:200,ok:true,json:async()=>({data:f})}}
 if(pathname==="/favorites")return {status:200,ok:true,json:async()=>fixtureFavorites};
 if(stallHealth&&pathname==="/health")return new Promise(()=>{});
 return {status:200,ok:true,json:async()=>pathname==="/health"?{status:serviceAvailable?"healthy":"unhealthy",upgradePending:false}:pathname==="/ready"?{status:"ready"}:pathname==="/spaces"?catalog:pathname==="/server"?{server:"ws://fixture.invalid/push",config:{server:{roomList:true}}}:[]}
 }
 global.WebSocket=class{constructor(){sockets.push(this)}close(){this.closed=true}send(){}}
 const scripting={Navigation:{present:({element})=>{app=element;return new Promise(()=>{})},useDismiss:()=>()=>{native.dismiss++}},Script:{metadata:{version:"0.6.7"},supportsMinimization:()=>true,minimize:async()=>{native.minimize++;return true},exit:()=>{}},
  AppEvents:{scenePhase:{addListener(fn){sceneListeners.add(fn)},removeListener(fn){sceneListeners.delete(fn)}}},
  useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==="function"?initial():initial};return [slots[i].value,v=>{const next=typeof v==="function"?v(slots[i].value):v;if(!Object.is(next,slots[i].value)){slots[i].value=next;dirty=true}}]},
  useObservable(initial){const i=cursor++;if(!slots[i]){const observable={value:initial,setValue(v){if(!Object.is(this.value,v)){this.value=v;dirty=true}}};slots[i]={observable}}return slots[i].observable},
  useMemo(fn,deps){const i=cursor++,old=slots[i];if(!old||old.deps.length!==deps.length||deps.some((v,j)=>!Object.is(v,old.deps[j]))){slots[i]={deps,value:fn()}}return slots[i].value},
  useRef(initial){const i=cursor++;return slots[i]||(slots[i]={current:initial})},
  useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((x,j)=>!Object.is(x,old.deps[j]))||deps.length!==old.deps.length){effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()}})}}
 }
 for(const k of ["Group","List","Section","NavigationStack","TabView","Tab","Menu","Picker","VStack","HStack","ZStack","Spacer","Text","Image","Button","ScrollView","TextField","SecureField","ProgressView","Divider"])scripting[k]=k
 const load=Module._load
 Module._load=function(name,...args){if(name==="scripting")return scripting;return load.call(this,name,...args)}
 function expand(v){if(v==null||v===false||v===true)return [];if(Array.isArray(v))return v.flatMap(expand);if(typeof v!=="object")return [v];if(typeof v.type==="function")return expand(v.type(v.props));if(v.type==="TabView"){const tabs=v.props.children.flat();const current=tabs.find(t=>t.props.value===v.props.selection.value);assert.ok(current,"missing selected native tab");return [{...v,children:expand(current)}]}return [{...v,children:expand(v.props.children)}]}
 function render(){let cycles=0;do{assert.ok(++cycles<25,"render loop");dirty=false;cursor=0;tree=expand(app.type(app.props));while(effects.length)effects.shift()()}while(dirty);return tree}
 function all(v,pred){if(Array.isArray(v))return v.flatMap(x=>all(x,pred));if(!v||typeof v!=="object")return [];return [...(pred(v)?[v]:[]),...all(v.children,pred)]}
 function label(v){return (v.children||[]).flatMap(x=>typeof x==="object"?[label(x)]:[String(x)]).join("")}
 function btn(text){const b=all(tree,x=>x.type==="Button"&&(x.props.title===text||label(x)===text))[0];assert.ok(b,"missing button "+text);assert.notEqual(b.props.disabled,true);return b}
 function icon(name){const b=all(tree,x=>x.type==="Button"&&all(x.children,y=>y.type==="Image"&&y.props.systemName===name).length)[0];assert.ok(b,"missing icon "+name);assert.notEqual(b.props.disabled,true);return b}
 // Keep real event-loop yields, but expose multi-second deadlines to the test.
 const realSetTimeout=global.setTimeout,realClearTimeout=global.clearTimeout,scheduled=new Map();
 let timerId=-1;
 global.setTimeout=(fn,ms,...args)=>{if(ms<1000)return realSetTimeout(fn,ms,...args);const id=timerId--;scheduled.set(id,{fn:()=>fn(...args),ms});return id};
 global.clearTimeout=id=>{if(typeof id==="number"&&id<0)scheduled.delete(id);else realClearTimeout(id)};
 function fire(ms){const entry=[...scheduled].find(([,v])=>v.ms===ms);assert.ok(entry,"missing deadline "+ms);scheduled.delete(entry[0]);entry[1].fn()}
 function statusHas(text){return all(tree,x=>x.type==="Text"&&label(x).includes(text)).length>0}
 const wait=ms=>new Promise(r=>realSetTimeout(r,ms))
 const emit=(s,event,data)=>s.onmessage(JSON.stringify({event,data}))
 try{
  require(path.resolve(bundle));assert.ok(app)
  render();await wait(30);render();assert.equal(sockets.length,1);assert.equal(clipboardReads,0,"startup must not read the clipboard")
  assert.equal(all(tree,x=>x.type==="TextField"&&x.props.prompt==="输入或粘贴消息")[0].props.value,"");
  const first=sockets[0];first.onopen();await wait(5);render()
  assert.ok(all(tree,x=>x.type==="Text"&&label(x).includes("正在同步历史")).length)
  assert.ok(all(tree,x=>x.type==="TextField"&&x.props.prompt==="输入或粘贴消息").length)
  clipboardValue=undefined;
  function draftField(){return all(tree,x=>x.type==="TextField"&&x.props.prompt==="输入或粘贴消息")[0]}
  // Native input callbacks can also clear the text with undefined/null.
  for(const value of [undefined,null,"",42,{}]){draftField().props.onChanged(value);render();assert.equal(draftField().props.value,"")}
  draftField().props.onChanged("  typed text  ");render();assert.equal(draftField().props.value,"  typed text  ");
  await icon("clipboard").props.action();render();assert.equal(draftField().props.value,"  typed text  ");
  draftField().props.onChanged(undefined);render();assert.equal(draftField().props.value,"");
  // A URL is used when the text read is absent; the URL must be a string.
  clipboardURL="https://example.invalid/fixture";
  await icon("clipboard").props.action();render();assert.equal(draftField().props.value,"https://example.invalid/fixture");
  draftField().props.onChanged("");render();
  clipboardValue=null;clipboardURL=undefined;
  await icon("clipboard").props.action();render();assert.equal(draftField().props.value,"");

  const readsAfterPaste=clipboardReads;
  assert.ok(readsAfterPaste>0,"manual paste reads the system clipboard");
  assert.equal(all(tree,x=>x.type==="Text"&&label(x)==="系统剪贴板没有文本或链接").length,1,"notice appears once");
  function checkLayout(){
   assert.equal(all(tree,x=>x.type==="NavigationStack").length,1);
   assert.equal(all(tree,x=>x.type==="ZStack").length,0,"no overlapping layout");
   assert.equal(all(tree,x=>x.type==="Button"&&all(x.children,y=>y.type==="Button").length).length,0,"no nested buttons");
   const scroll=all(tree,x=>x.type==="ScrollView"||x.type==="List");
   assert.equal(scroll.length,1,"one scrolling root on each page");
   const nav=all(tree,x=>x.type==="TabView");assert.equal(nav.length,1);
   assert.equal(nav[0].props.tabBarMinimizeBehavior,"never");
   assert.deepEqual(nav[0].props.children.map(t=>[t.type,t.props.title,t.props.value]),[["Tab","剪贴板","history"],["Tab","收藏","favorites"],["Tab","下载","downloads"],["Tab","设置","settings"]]);
   assert.equal(all(tree,x=>x.type==="Button"&&x.props.frame?.height===52).length,0,"manual tab capsule removed");

  }
  function selectTab(value){all(tree,x=>x.type==="TabView")[0].props.selection.setValue(value);render()}
  checkLayout();
  for(const [tab,title] of [["favorites","收藏"],["downloads","下载"],["settings","设置"],["history","云剪贴板"]]){
   selectTab(tab);assert.ok(all(tree,x=>x.type==="Text"&&x.props.font==="title2"&&label(x)===title).length,"tab "+tab);checkLayout()
  }
  clipboardValue="foreground clipboard";for(const fn of sceneListeners)fn("background");for(const fn of sceneListeners)fn("active");await wait(10);render();assert.equal(clipboardReads,readsAfterPaste,"tab switches and foreground must not read the clipboard");assert.equal(draftField().props.value,"");
  await icon("minus").props.action();assert.equal(native.minimize,1)
  // Refresh while handshake is pending, then prove stale old events do not populate the feed.
  btn("停止连接").props.action();render();assert.ok(statusHas("已停止连接"));assert.equal(first.closed,true)
  btn("重试连接").props.action();render();await wait(30);render();assert.equal(sockets.length,2)
  const current=sockets[1];current.onopen()
  emit(first,"receiveMulti",[{id:999,type:"text",room:"default",timestamp:1,content:"STALE"}]);emit(first,"config",{})
  const data=Array.from({length:70},(_,i)=>({id:i+1,type:"text",room:"default",timestamp:1700000000+i,content:i===68?"fixture-69 English first line\nShort second line":i===67?"fixture-68 中文首行\n第二行":"fixture-"+(i+1)}))
  emit(current,"receiveMulti",data);current.onmessage({toRawString:()=>JSON.stringify({event:"config",data:{}})})
  // Native callback must not perform an immediate UI update.
  assert.equal(dirty,false)
  await wait(60);render();assert.equal(clipboardReads,readsAfterPaste,"history sync must not read the clipboard");checkLayout()
  assert.equal(all(tree,x=>x.type==="Text"&&/^fixture-\d+\b/.test(label(x))).length,20)
  assert.equal(all(tree,x=>x.type==="Text"&&label(x)==="STALE").length,0)
  assert.ok(all(tree,x=>x.type==="Picker"&&x.props.pickerStyle==="segmented").length)
  assert.equal(all(tree,x=>x.type==="List").length,1,"native list is necessary for swipe");
  const swipeRows=all(tree,x=>x.props.leadingSwipeActions&&x.props.trailingSwipeActions);
  assert.equal(swipeRows.length,20);
  for(const row of swipeRows){
    assert.equal(row.props.leadingSwipeActions.allowsFullSwipe,false);
    assert.equal(row.props.trailingSwipeActions.allowsFullSwipe,false);
    assert.equal(all(row,x=>x.type==="Button").length,1,"only the detail button stays visible");
    const text=all(row,x=>x.type==="Text"&&/^fixture-\d+/.test(label(x)))[0];
    assert.equal(text.props.multilineTextAlignment,"leading");assert.equal(text.props.frame.alignment,"leading");
  }
  for(const sample of ["English first line","中文首行"]){assert.ok(all(tree,x=>x.type==="Text"&&label(x).includes(sample)&&x.props.multilineTextAlignment==="leading").length);}
  const initialRowBuilds=rowBuilds;
  for(let i=0;i<30;i++){draftField().props.onChanged("edit-"+i);render();}
  draftField().props.onChanged("");render();
  assert.equal(rowBuilds,initialRowBuilds,"draft edits must reuse message row nodes");
  console.log("PERF_DRAFT_EDITS 31 additional_message_row_builds",rowBuilds-initialRowBuilds);
  const firstRow=swipeRows.find(x=>label(x).includes("fixture-70"));
  await firstRow.props.trailingSwipeActions.actions[0].props.action();render();assert.equal(clipboardWrites.at(-1),"fixture-70");
  await firstRow.props.leadingSwipeActions.actions[0].props.action();render();assert.equal(favoriteWrites.at(-1).id,70);
  assert.equal(all(tree,x=>x.props.leadingSwipeActions&&label(x).includes("fixture-70"))[0].props.leadingSwipeActions.actions[0].props.title,"取消收藏");
  btn("加载更多").props.action();render()
  assert.equal(all(tree,x=>x.type==="Text"&&/^fixture-\d+\b/.test(label(x))).length,40)
  const message=all(tree,x=>x.type==="Button"&&label(x).includes("fixture-70"))[0];assert.ok(message);message.props.action();render()
  const host=all(tree,x=>x.props.sheet)[0];assert.ok(host.props.sheet.isPresented,"native sheet opens");
  checkLayout();assert.equal(all(tree,x=>x.type==="Text"&&/^fixture-\d+\b/.test(label(x))).length,40,"underlying list preserved");
  const modal=expand(host.props.sheet.content);
  assert.ok(all(modal,x=>x.type==="Text"&&label(x)==="消息详情").length);
  assert.deepEqual(modal[0].props.presentationDetents,["medium","large"]);
  assert.equal(modal[0].props.presentationDragIndicator,"visible");
  assert.equal(all(modal,x=>x.type==="ScrollView").length,1);
  assert.ok(all(modal,x=>x.type==="Text"&&label(x)==="复制").length);
  assert.ok(all(modal,x=>x.type==="Text"&&label(x)==="fixture-70"&&x.props.multilineTextAlignment==="leading").length);
  const actionRow=all(modal,x=>x.type==="HStack"&&x.children.length===3&&x.children[0].type==="Button"&&x.children[1].type==="Button"&&x.children[2].type==="Menu")[0];
  assert.ok(actionRow,"detail actions share a single three-column row");
  assert.ok(all(expand(actionRow.children[2].props.label),x=>x.type==="Text"&&label(x)==="更多").length);
  assert.ok(all(actionRow.children[2],x=>x.type==="Button"&&x.props.title==="移动到空间").length);
  assert.ok(all(actionRow.children[2],x=>x.type==="Button"&&x.props.title==="永久删除收藏").length);
  assert.ok(all(actionRow.children[2],x=>x.type==="Button"&&x.props.title==="撤销云端消息").length);
  const close=all(modal,x=>x.type==="Button"&&all(x.children,y=>y.type==="Image"&&y.props.systemName==="xmark").length)[0];
  close.props.action();render();assert.equal(all(tree,x=>x.props.sheet)[0].props.sheet.isPresented,false);checkLayout();
  // Gesture dismissal must also clear the detail state without resetting the feed.
  all(tree,x=>x.type==="Button"&&label(x).includes("fixture-70"))[0].props.action();render();
  all(tree,x=>x.props.sheet)[0].props.sheet.onChanged(false);render();
  assert.equal(all(tree,x=>x.props.sheet)[0].props.sheet.isPresented,false);
  assert.equal(all(tree,x=>x.type==="Text"&&/^fixture-\d+\b/.test(label(x))).length,40);
  if([...scheduled.values()].some(v=>v.ms===1800)){fire(1800);render()}
  // Failed readiness must not open another WebSocket; stop while retry is scheduled.
  serviceAvailable=false;
  icon("arrow.clockwise").props.action();render();await wait(20);render();
  assert.equal(sockets.length,2);assert.ok(statusHas("连接失败"));
  btn("停止连接").props.action();render();assert.ok(statusHas("已停止连接"));assert.equal(scheduled.size,0);
  // A native request which never settles is bounded by the overall deadline.
  serviceAvailable=true;stallHealth=true;
  btn("重试连接").props.action();render();await wait(20);render();fire(8000);render();
  assert.ok(statusHas("服务可用性检查超时"));assert.equal(sockets.length,2);
  btn("停止连接").props.action();render();stallHealth=false;
  // Connection that never fires onopen has its own five-second deadline.
  btn("重试连接").props.action();render();await wait(20);render();
  const unopened=sockets.at(-1);fire(5000);render();
  assert.ok(statusHas("实时连接超时"));assert.equal(unopened.closed,true);
  btn("停止连接").props.action();render();assert.equal(scheduled.size,0);
  // Socket connects but the server never delivers config. Exhaust all retries.
  btn("重试连接").props.action();render();await wait(20);render();
  for(let i=0;i<3;i++){
   const pending=sockets.at(-1);pending.onopen();await wait(10);render();
   const sync=[...scheduled].find(([,v])=>v.ms>10000&&v.ms<=12000);
   assert.ok(sync,"history deadline");scheduled.delete(sync[0]);sync[1].fn();render();
   assert.ok(statusHas("历史同步超时"));assert.equal(pending.closed,true);
   if(i<2){fire(1000*(2**i));await wait(20);render();}
  }
  assert.ok(statusHas("点击重试"));assert.equal(scheduled.size,0);
  selectTab("downloads");assert.ok(statusHas("下载"));
  selectTab("settings");assert.ok(statusHas("设置"));
  icon("xmark").props.action();assert.equal(native.dismiss,1)
 }finally{
  for(const s of slots)s?.cleanup?.()
  Module._load=load;global.setTimeout=realSetTimeout;global.clearTimeout=realClearTimeout
 }
})
