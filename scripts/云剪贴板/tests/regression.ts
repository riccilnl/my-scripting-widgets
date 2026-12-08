import { Clip, Favorite, scope, clip, merge, parseFavorite, favoriteMatches, fileProtected, updateExisting, expired, classify, filterClips, fileIcon } from "../api";
import { incoming, HistorySnapshot } from "../history";
import { safeName, sameSource } from "../downloads";
export function regression(){
 const text:Clip={id:1,type:"text",room:"default",timestamp:10,content:"Hello"};
 const file:Clip={id:2,type:"file",room:"default",timestamp:20,name:"x.pdf",size:5,cache:"x",expire:50};
 const fav:Favorite={id:"f",type:"file",content:"x.pdf",createTime:30,data:file};
 const snapshot=new HistorySnapshot();
 snapshot.receive(incoming([text,file,{...text,room:"other"}],true,"default"));
 snapshot.receive(incoming({...text,content:"new"},false,"default"));
 snapshot.update({id:2,expire:100});
 snapshot.update({id:99,expire:100});
 snapshot.revoke(1);
 const result=snapshot.finish();
 const source={base:"http://localhost:9501",room:"default",cache:"x",name:"x.pdf",size:5};
 return {
  roomDefault:scope("")==="default",
  exactRoom:scope(" a ")===" a ",
  malformed:clip({...file,size:-1})===null&&clip({...text,content:42})===null,
  emptyText:clip({id:4,type:"text",room:"default",timestamp:1})?.content==="",
  roomIsolation:incoming([{...text,room:"other"},text],true,"default").length===1,
  dedup:merge([],[text,{...text,content:"new"}]).length===1&&merge([],[text,{...text,content:"new"}])[0].content==="new",
  snapshot:result.length===1&&result[0].id===2&&result[0].expire===100,
  clear:(snapshot.clear(),snapshot.finish().length===0),
  updateUnknown:updateExisting([text],{id:99,content:"bad"}).length===1,
  updateRoom:updateExisting([text],{id:1,room:"other"})[0].room==="default",
  favoriteParse:parseFavorite(fav)?.id==="f"&&parseFavorite({...fav,data:{id:3}})===null,
  favoriteIdentity:favoriteMatches(fav,file)&&!favoriteMatches(fav,{...file,id:3})&&fileProtected([fav],{...file,id:3}),
  expiry:expired(file,false,50)&&!expired(file,true,100)&&!expired(file,false,49),
  category:classify({...text,content:"https://example.org"})==="link"&&classify(text)==="text"&&classify(file)==="file",
  search:filterClips(text,"HELLO","text")&&!filterClips(text,"hello","file")&&filterClips(file,"PDF","all"),
  fileIcon:fileIcon(file)==="doc.text"&&fileIcon({...file,name:"x.zip"})==="archivebox",
  pathName:safeName("../x.txt")===".._x.txt"&&safeName("..")==="file"&&safeName("中".repeat(100)).length===60,
  cacheScope:sameSource(source,{...source})&&!sameSource(source,{...source,room:"other"})&&!sameSource(source,{...source,base:"https://example.org"})&&!sameSource(source,{...source,size:6})
 };
}
