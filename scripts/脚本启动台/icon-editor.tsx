import { Button, HStack, Image, List, NavigationStack, Section, Spacer, Text, TextField, VStack, useState } from "scripting"
import { ScriptIcon } from "./script-icon"
import { hasCustomIcon, pickIcon, prepareIcon, readCustomIcon, removeCustomIcon, saveCustomIcon } from "./icon-cache"
import type { WidgetScriptItem } from "./shared"

export function IconEditor({item, onClose, onSaved}: {item:WidgetScriptItem;onClose:()=>void;onSaved:()=>void}) {
  const [draft,setDraft]=useState<string|null>(null)
  const [url,setUrl]=useState("")
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState("")
  const [hasIcon,setHasIcon]=useState(hasCustomIcon(item.name))
  const [confirmReset,setConfirmReset]=useState(false)
  const image=draft ? UIImage.fromBase64String(draft) : readCustomIcon(item.name)

  async function choose(source:"photos"|"files"|"url") {
    if (busy) return
    setBusy(true);setMessage("");setConfirmReset(false)
    try {
      const picked=await pickIcon(source,url)
      if (!picked) return
      setDraft(prepareIcon(picked))
    } catch(e) {setMessage(String(e))}
    finally {setBusy(false)}
  }
  function save() {
    if (!draft||busy) return
    try {
      saveCustomIcon(item.name,draft)
      setDraft(null);setHasIcon(true);onSaved();onClose()
    } catch(e) {setMessage(String(e))}
  }
  function reset() {
    if (busy) return
    if (!confirmReset) {setConfirmReset(true);return}
    try {
      removeCustomIcon(item.name);setDraft(null);setHasIcon(false);setConfirmReset(false);setMessage("");onSaved()
    } catch(e) {setMessage(String(e))}
  }
  return <NavigationStack presentationDetents={["large"]}>
    <List listStyle="insetGroup" navigationTitle="编辑图标" navigationBarTitleDisplayMode="inline"
      toolbar={{topBarLeading:<Button title="关闭" disabled={busy} action={onClose} />,topBarTrailing:<Button title="保存" disabled={busy||!draft} action={save} />}}>
      <Section>
        <VStack alignment="center" spacing={12} padding={{vertical:18}} frame={{maxWidth:"infinity"}}>
          <ScriptIcon item={item} size={96} customImage={image} />
          <Text font="headline" lineLimit={2}>{item.name}</Text>
          <Text font="caption" foregroundStyle="secondaryLabel">{draft?"新图标预览 · 尚未保存":hasIcon?"自定义图标 · 已缓存":"默认图标"}</Text>
          {draft?<Button title="撤销本次选择" action={()=>{setDraft(null);setMessage("")}} disabled={busy} />:null}
        </VStack>
      </Section>
      <Section header={<Text>图片来源</Text>} footer={<Text>图片自动居中裁为正方形并缩小缓存。导入后点击右上角保存。</Text>}>
        <Button title="从相册选择" systemImage="photo.on.rectangle" disabled={busy} action={()=>{void choose("photos")}} />
        <Button title="从文件导入" systemImage="folder" disabled={busy} action={()=>{void choose("files")}} />
        <TextField title="图片链接" prompt="https://…" value={url} onChanged={setUrl} />
        <Button title={busy?"正在处理…":"下载并预览"} systemImage="arrow.down.circle" disabled={busy||!url.trim()} action={()=>{void choose("url")}} />
        {message?<Text font="caption" foregroundStyle="systemRed">{message}</Text>:null}
      </Section>
      <Section header={<Text>图标管理</Text>} footer={<Text>同一脚本在所有分组中共用图片；不会修改原脚本。锁屏组件仍使用系统单色图案。</Text>}>
        <Button title={confirmReset?"确认恢复默认图标":"恢复默认图标"} systemImage="arrow.counterclockwise" role="destructive" disabled={busy||!hasIcon} action={reset} />
        {confirmReset?<Button title="取消" action={()=>setConfirmReset(false)} />:null}
      </Section>
    </List>
  </NavigationStack>
}
