import { Section, HStack, VStack, Spacer, Text, Image, Button } from "scripting";
import { Profile, Clip, Favorite, expired, fileIcon } from "./api";
import { LocalFile } from "./downloads";
import { MessageItem } from "./message-model";
import { bytes, caption, Glyph, shortTime, dayLabel } from "./theme";
export type RowActions={profile:Profile;open:(c:Clip,f?:Favorite)=>void;favorite:(c:Clip,f?:Favorite)=>void|Promise<void>;copyOrDownload:(c:Clip)=>void|Promise<void>};
type Props={profile:Profile;items:MessageItem[];online:boolean;busy:boolean;favoriteFor:(c:Clip)=>Favorite|undefined;cached:(c:Clip)=>LocalFile|undefined;protectedFile:(c:Clip)=>boolean;actions:{current:RowActions}};
export function messageSections({profile,items,online,busy,favoriteFor,cached,protectedFile,actions}:Props){
 const groups:{name:string;items:MessageItem[]}[]=[];
 for(const item of items){const name=dayLabel(item.c.timestamp),last=groups[groups.length-1];if(last&&last.name===name)last.items.push(item);else groups.push({name,items:[item]});}
 return groups.map((group,i)=><Section key={group.name+"-"+i} header={<Text font="caption" multilineTextAlignment="leading">{group.name}</Text>}>{group.items.map(({c,f})=>{
  const isFile=c.type==="file",local=isFile?cached(c):undefined,unavailable=expired(c,!!f||protectedFile(c)),marked=f||favoriteFor(c);
  const label=isFile?c.name||"未命名文件":(c.content||"").trim()||"空文本";
  return <HStack key={f?.id||String(c.id)} spacing={0} listRowInsets={{top:0,bottom:0,leading:12,trailing:12}}
    leadingSwipeActions={busy||!online?undefined:{allowsFullSwipe:false,actions:[<Button title={marked?"取消收藏":"收藏"} systemImage={marked?"star.slash":"star"} tint="systemOrange" action={()=>{if(actions.current.profile===profile)return actions.current.favorite(c,marked);}}/>]}}
    trailingSwipeActions={busy||(isFile&&!local&&!online)?undefined:{allowsFullSwipe:false,actions:[<Button title={isFile?(local?"打开":"下载"):"复制"} systemImage={isFile?(local?"folder":"arrow.down"):"doc.on.doc"} tint="systemBlue" action={()=>{if(actions.current.profile===profile)return actions.current.copyOrDownload(c);}}/>]}}>
   <Button buttonStyle="plain" action={()=>{if(actions.current.profile===profile)actions.current.open(c,f||marked);}} frame={{maxWidth:"infinity",alignment:"leading"}}>
    <HStack alignment="top" spacing={10} padding={{vertical:12}} frame={{maxWidth:"infinity",alignment:"leading"}}>
     {isFile?<Glyph icon={fileIcon(c)} size={36}/>:null}
     <VStack alignment="leading" spacing={6} frame={{maxWidth:"infinity",alignment:"leading"}}>
      <Text font="body" foregroundStyle="label" multilineTextAlignment="leading" lineLimit={isFile?2:3} frame={{maxWidth:"infinity",alignment:"leading"}}>{label}</Text>
      <HStack spacing={6} frame={{maxWidth:"infinity",alignment:"leading"}}><Text font="caption" foregroundStyle="secondaryLabel" multilineTextAlignment="leading">{shortTime(c.timestamp)}{isFile?" · "+bytes(c.size):""}</Text>{isFile&&local?caption("已下载"):isFile&&unavailable?caption("可能已过期"):null}<Spacer minLength={0}/>{marked?<Image systemName="star.fill" font="caption2" foregroundStyle="systemOrange"/>:null}</HStack>
     </VStack>
     <Image systemName="chevron.right" font="caption" foregroundStyle="tertiaryLabel" padding={{top:4}}/>
    </HStack>
   </Button>
  </HStack>;
 })}</Section>);
}
