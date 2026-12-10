import { Clip, clip, scope, updateExisting } from "./api";
// 初次握手使用独立快照；config 到达才发布。重连时不提前清空旧列表。
export function incoming(data:unknown,multi:boolean,room:string):Clip[]{const values=multi?(Array.isArray(data)?data:[]):[data];const result:Clip[]=[];for(const value of values){const c=clip(value);if(c&&scope(c.room||"")===scope(room))result.push(c);}return result;}
export class HistorySnapshot{
 private items=new Map<number,Clip>();
 receive(items:Clip[]){for(const c of items)this.items.set(c.id,c);}
 revoke(id:number){this.items.delete(id);}
 update(data:any){if(!Number.isSafeInteger(data?.id))return;const old=this.items.get(data.id);if(old){const next=updateExisting([old],data)[0];this.items.set(old.id,next);}}
 clear(){this.items.clear();}
 finish(){return Array.from(this.items.values()).sort((a,b)=>(b.timestamp||0)-(a.timestamp||0)||b.id-a.id);}
}
