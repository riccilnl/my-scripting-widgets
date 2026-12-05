import {HStack,Spacer,Text,ProgressView} from "scripting";
export const uiRuntime={operation:false};
export const errorText=(e:any)=>String(e?.message||e);
export const caption=(v:string)=><Text font="caption" foregroundStyle="secondaryLabel">{v}</Text>;
export const bad=(v:string)=><Text font="footnote" foregroundStyle="systemRed">{v}</Text>;
export const spin=()=> <HStack><Spacer/><ProgressView progressViewStyle="circular"/><Spacer/></HStack>;
export function Field({label,value}:{label:string,value:any}){return <HStack><Text>{label}</Text><Spacer/><Text foregroundStyle="secondaryLabel" multilineTextAlignment="trailing">{String(value??"—")}</Text></HStack>;}
