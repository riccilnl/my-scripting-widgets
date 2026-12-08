import { VStack, HStack, ZStack, Spacer, Text, Image, Button } from "scripting";
type Tone="normal"|"primary"|"danger";
export const time=(n?:number)=>n?new Date(n*1000).toLocaleString():"";
export const bytes=(n?:number)=>!n?"0 B":n<1024?n+" B":n<1048576?(n/1024).toFixed(1)+" KB":(n/1048576).toFixed(1)+" MB";
export const caption=(s:string)=><Text font="caption" foregroundStyle="secondaryLabel">{s}</Text>;
export function Action({icon,title,action,disabled=false,tone="normal"}:{icon:string;title:string;action:()=>void|Promise<void>;disabled?:boolean;tone?:Tone}){
 const fg=disabled?"tertiaryLabel":tone==="primary"?"white":tone==="danger"?"systemRed":"label";
 return <Button buttonStyle="plain" disabled={disabled} action={action} frame={{maxWidth:"infinity"}}><HStack spacing={7} frame={{maxWidth:"infinity",minHeight:44}} background={tone==="primary"&&!disabled?"systemBlue":"tertiarySystemFill"} clipShape={{type:"rect",cornerRadius:12}}><Image systemName={icon} foregroundStyle={fg}/><Text font="subheadline" fontWeight="medium" foregroundStyle={fg}>{title}</Text></HStack></Button>;
}
export function Round({icon,action,disabled=false,primary=false,danger=false}:{icon:string;action:()=>void|Promise<void>;disabled?:boolean;primary?:boolean;danger?:boolean}){
 return <Button buttonStyle="plain" disabled={disabled} action={action}><ZStack frame={{width:42,height:42}} background={primary&&!disabled?"systemBlue":"tertiarySystemFill"} clipShape="circle"><Image systemName={icon} font="body" foregroundStyle={disabled?"tertiaryLabel":primary?"white":danger?"systemRed":"label"}/></ZStack></Button>;
}
export function Glyph({icon,size=38}:{icon:string;size?:number}){return <ZStack frame={{width:size,height:size}} background="tertiarySystemFill" clipShape={{type:"rect",cornerRadius:11}}><Image systemName={icon} font="title3" foregroundStyle="systemBlue"/></ZStack>;}
export function Group({children}:{children:any}){return <VStack alignment="leading" spacing={0} frame={{maxWidth:"infinity",alignment:"leading"}} background="secondarySystemGroupedBackground" clipShape={{type:"rect",cornerRadius:18}}>{children}</VStack>;}
export function SectionTitle({title,detail}:{title:string;detail?:string}){return <HStack padding={{leading:4,trailing:4,top:4,bottom:1}}><Text font="headline" fontWeight="semibold">{title}</Text><Spacer/>{detail?caption(detail):null}</HStack>;}
export function Empty({icon,title,detail}:{icon:string;title:string;detail:string}){return <VStack spacing={9} padding={{top:38,bottom:38,leading:20,trailing:20}} frame={{maxWidth:"infinity"}}><Image systemName={icon} font="largeTitle" foregroundStyle="secondaryLabel"/><Text font="headline">{title}</Text><Text font="footnote" foregroundStyle="secondaryLabel" multilineTextAlignment="center">{detail}</Text></VStack>;}
export function Field({label,children}:{label:string;children:any}){return <VStack alignment="leading" spacing={6} padding={{top:11,bottom:11,leading:14,trailing:14}}><Text font="caption" foregroundStyle="secondaryLabel">{label}</Text>{children}</VStack>;}
export function shortTime(n?:number){if(!n)return "";const d=new Date(n*1000),now=new Date();return d.toDateString()===now.toDateString()?d.toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"}):d.toLocaleDateString(undefined,{month:"short",day:"numeric"});}
export function dayLabel(n?:number){if(!n)return "其他";const d=new Date(n*1000),now=new Date(),y=new Date();y.setDate(y.getDate()-1);return d.toDateString()===now.toDateString()?"今天":d.toDateString()===y.toDateString()?"昨天":d.toLocaleDateString();}
