import { Button, HStack, Image, List, NavigationStack, Section, Spacer, Text, TextField, VStack, useState } from "scripting"
import { ScriptIcon } from "./script-icon"
import type { WidgetScriptItem } from "./shared"

export function RenameEditor({from,catalog,suggestions,onClose,onConfirm}:{from:string;catalog:WidgetScriptItem[];suggestions:string[];onClose:()=>void;onConfirm:(to:string)=>string|null}) {
  const [query,setQuery]=useState("")
  const [selected,setSelected]=useState<string|null>(suggestions[0]??null)
  const [message,setMessage]=useState("")
  const filtered=catalog.filter(e=>e.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  function row(item:WidgetScriptItem){
    return <Button key={item.name} buttonStyle="plain" action={()=>{setSelected(item.name);setMessage("")}}>
      <HStack spacing={12}>
        <ScriptIcon item={item} size={38}/>
        <Text lineLimit={2}>{item.name}</Text><Spacer/>
        <Image systemName={selected===item.name?"checkmark.circle.fill":"circle"} font={20} foregroundStyle={selected===item.name?"systemBlue":"tertiaryLabel"}/>
      </HStack>
    </Button>
  }
  return <NavigationStack presentationDetents={["large"]}>
    <List listStyle="insetGroup" navigationTitle="关联改名脚本" navigationBarTitleDisplayMode="inline"
      toolbar={{topBarLeading:<Button title="取消" action={onClose}/>,topBarTrailing:<Button title="确认迁移" disabled={!selected} action={()=>{if(selected){const error=onConfirm(selected);if(error)setMessage(error)}}}/>}}>
      <Section>
        <HStack spacing={12}>
          <ScriptIcon item={{name:from,icon:null,color:null}} size={46}/>
          <VStack alignment="leading" spacing={4}><Text font="headline">{from}</Text><Text font="caption" foregroundStyle="systemOrange">旧名称未找到</Text></VStack>
          <Spacer/>
        </HStack>
        <Text font="caption" foregroundStyle="secondaryLabel">确认新名称后，更新所有分组中的旧入口和启动链接，原位置及自定义图片保留。</Text>
        {selected?<HStack><Text>新名称</Text><Spacer/><Text foregroundStyle="systemBlue" lineLimit={2}>{selected}</Text></HStack>:null}
        {message?<Text font="caption" foregroundStyle="systemRed">{message}</Text>:null}
      </Section>
      {suggestions.length?<Section header={<Text>可能的改名脚本</Text>} footer={<Text>文件元数据相符，但不能证明一定是同一个脚本，请确认。</Text>}>
        {catalog.filter(e=>suggestions.includes(e.name)).map(row)}
      </Section>:null}
      <Section header={<Text>已安装脚本</Text>}>
        <TextField title="搜索" prompt="新脚本名称" value={query} onChanged={setQuery}/>
        {filtered.filter(e=>!suggestions.includes(e.name)).map(row)}
      </Section>
    </List>
  </NavigationStack>
}
