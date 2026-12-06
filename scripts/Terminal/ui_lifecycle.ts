// UI lifecycle is scoped to interactive entry only; MCP operations do not install UI hooks.
import { Script,AppEvents } from "scripting"
type Listener=(hidden:boolean)=>void
export class VisibilityState{
 private minimized=false
 private background=false
 private listeners=new Set<Listener>()
 get hidden(){return this.minimized||this.background}
 private change(update:()=>void){const before=this.hidden;update();if(before!==this.hidden)for(const fn of Array.from(this.listeners)){try{fn(this.hidden)}catch{}}}
 setMinimized(v:boolean){this.change(()=>{this.minimized=v})}
 setBackground(v:boolean){this.change(()=>{this.background=v})}
 subscribe(fn:Listener){this.listeners.add(fn);fn(this.hidden);return ()=>{this.listeners.delete(fn)}}
}
export const uiVisibility=new VisibilityState()
export function canMinimize(){try{return typeof Script.supportsMinimization==="function"&&Script.supportsMinimization()}catch{return false}}
export async function minimizeUI(){try{return canMinimize()&&await Script.minimize()===true}catch{return false}}
export function installUILifecycle(){
 const cleanup:(()=>void)[]=[]
 let closed=false
 const dispose=()=>{if(closed)return;closed=true;for(const fn of cleanup.reverse())try{fn()}catch{}}
 try{
  if(canMinimize()){
   Script.enableMinimize(true)
   cleanup.push(()=>Script.enableMinimize(false))
   uiVisibility.setMinimized(Script.isMinimized())
   cleanup.push(Script.onMinimize(()=>uiVisibility.setMinimized(true)))
   cleanup.push(Script.onResume(event=>{if(event.resumeFromMinimized||!Script.isMinimized())uiVisibility.setMinimized(false)}))
  }
  if(typeof AppEvents!=="undefined"&&AppEvents.scenePhase){
   const listener=(phase:string)=>{if(phase==="background")uiVisibility.setBackground(true);else if(phase==="active")uiVisibility.setBackground(false)}
   AppEvents.scenePhase.addListener(listener);cleanup.push(()=>AppEvents.scenePhase.removeListener(listener))
  }
  return dispose
 }catch(e){dispose();throw e}
}
export function lifecycleSelfTest(){
 const v=new VisibilityState(),events:boolean[]=[]
 const off=v.subscribe(x=>events.push(x))
 v.setMinimized(true);v.setBackground(true);v.setMinimized(false)
 const holds=v.hidden
 v.setBackground(false);v.setBackground(false);off();v.setMinimized(true)
 const checks=[{name:"combined_visibility",ok:holds&&events.join(",")==="false,true,false"},{name:"listener_removed",ok:events.length===3},{name:"native_minimization_available",ok:canMinimize()&&typeof Script.onMinimize==="function"&&typeof Script.onResume==="function"},{name:"native_scene_api",ok:typeof AppEvents!=="undefined"&&typeof AppEvents.scenePhase.addListener==="function"}]
 return {ok:checks.every(x=>x.ok),passed:checks.filter(x=>x.ok).length,checks}
}
