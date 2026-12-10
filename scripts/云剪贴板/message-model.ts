import { Clip, Favorite, mergeFiles, classify, scope } from "./api";
import { LocalFile, Source } from "./downloads";
export type Kind="all"|"text"|"link"|"file";
export type MessageItem={c:Clip;f?:Favorite};
export const messageKey=(c:Clip)=>JSON.stringify([scope(c.room||""),c.id]);
export function favoriteIndex(favorites:Favorite[]){
 const messages=new Map<string,Favorite>(),files=new Set<string>();
 for(const f of favorites){const key=messageKey(f.data);if(!messages.has(key))messages.set(key,f);if(f.data.type==="file"&&f.data.cache)files.add(f.data.cache);}
 return {messages,files};
}
const sourceKey=(s:Source)=>JSON.stringify([s.base,s.room,s.cache,s.name]);
export function downloadIndex(files:LocalFile[]){
 const index=new Map<string,LocalFile[]>();
 for(const f of files){if(f.incomplete||!f.source)continue;const key=sourceKey(f.source),entries=index.get(key);if(entries)entries.push(f);else index.set(key,[f]);}
 return index;
}
export function lookupDownload(index:Map<string,LocalFile[]>,source:Source){
 return index.get(sourceKey(source))?.find(f=>f.source?.size===undefined||source.size===undefined||f.source.size===source.size);
}
export function filterMessages(rows:Clip[],favorites:Favorite[],query:string,kind:Kind){
 const q=query.trim().toLowerCase();
 const matches=(c:Clip)=>(kind==="all"||classify(c)===kind)&&(!q||(c.content||c.name||"").toLowerCase().includes(q));
 const source=kind==="file"?mergeFiles(rows,favorites):rows;
 return {history:source.filter(matches),favorites:favorites.filter(f=>matches(f.data))};
}
