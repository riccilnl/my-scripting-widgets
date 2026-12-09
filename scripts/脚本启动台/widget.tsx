import { HStack, Image, Link, Script, Text, VStack, Widget } from "scripting"
import { widgetGrid, normalizeProfile, resolveWidgetScripts, type WidgetScriptItem, type Profile } from "./shared"
import { ScriptIcon } from "./script-icon"

const settingsURL = (profile: Profile) => Script.createRunURLScheme(Script.name, { profile })

function EmptyWidget({ message, profile }: { message: string; profile: Profile }) {
  const family = String(Widget.family)
  if (family === "accessoryInline") return <Text widgetURL={settingsURL(profile)}>配置脚本启动台</Text>
  if (family === "accessoryRectangular") return <HStack spacing={6} widgetURL={settingsURL(profile)}><Image systemName="square.grid.2x2" font={20} /><VStack alignment="leading" spacing={2}><Text font={12} fontWeight="semibold">脚本启动台</Text><Text font={10} lineLimit={2}>{message}</Text></VStack></HStack>
  if (family === "accessoryCircular") return <VStack widgetURL={settingsURL(profile)}><Image systemName="plus.circle" font={26} /></VStack>
  return <VStack alignment="center" spacing={5} frame={{ maxWidth: "infinity", maxHeight: "infinity" }} widgetURL={settingsURL(profile)}>
    <Image systemName="square.grid.2x2" font={22} foregroundStyle="secondaryLabel" />
    <Text font={12} fontWeight="semibold" lineLimit={1}>脚本启动台</Text>
    <Text font={10} foregroundStyle="secondaryLabel" lineLimit={2}>{message}</Text>
  </VStack>
}

function Tile({ item, width, height, size, labelSize, tileSpacing, glyphScale }: { item: WidgetScriptItem; width: number; height: number; size: number; labelSize: number; tileSpacing: number; glyphScale: number }) {
  return <Link url={Script.createRunURLScheme(item.name)}>
    <VStack spacing={tileSpacing} alignment="center" frame={{ width, height }}>
      <ScriptIcon item={item} size={size} glyphScale={glyphScale} />
      <Text font={labelSize} fontWeight="medium" foregroundStyle="label" lineLimit={1} frame={{ maxWidth: "infinity" }}>{item.name}</Text>
    </VStack>
  </Link>
}

function Accessory({ items }: { items: WidgetScriptItem[] }) {
  const first = items[0]
  const family = String(Widget.family)
  if (family === "accessoryInline") return <HStack spacing={3} widgetURL={Script.createRunURLScheme(first.name)}>
    <Image systemName={first.icon ?? "play.circle"} /><Text lineLimit={1}>{first.name}</Text>
  </HStack>
  if (family === "accessoryCircular") return <VStack widgetURL={Script.createRunURLScheme(first.name)} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    <ScriptIcon item={first} size={36} monochrome circular />
  </VStack>
  return <HStack spacing={8} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
    {items.slice(0,2).map(item => <Link key={item.name} url={Script.createRunURLScheme(item.name)}>
      <VStack spacing={3} frame={{ maxWidth: "infinity" }}>
        <ScriptIcon item={item} size={23} monochrome />
        <Text font={10} lineLimit={1}>{item.name}</Text>
      </VStack>
    </Link>)}
  </HStack>
}

function LauncherWidget() {
  const profile = normalizeProfile(Widget.parameter)
  if (!profile) return <EmptyWidget profile="default" message="参数无效：填写 A、B、C 或留空" />
  const result = resolveWidgetScripts(profile)
  if (!result.items.length) return <EmptyWidget profile={profile} message={result.error ?? (result.missing ? "所选脚本不可用，点此调整" : "点此选择脚本")} />
  if (Widget.family.startsWith("accessory")) return <Accessory items={result.items} />
  const count = result.items.length + (result.missing ? 1 : 0)
  const g = widgetGrid(Widget.family, Widget.displaySize.width, Widget.displaySize.height, count)
  // Do not hide a valid script just to display a repair entry in a full grid.
  const items = result.items.slice(0,g.capacity)
  const needsRepair = result.missing > 0 && items.length < g.capacity
  const visible = items.length + (needsRepair ? 1 : 0)
  const {columns,rows,columnGap,rowGap,cellW,cellH,iconSize,labelSize,tileSpacing,glyphScale,alignPartial} = g
  return <VStack alignment="center" spacing={rowGap} frame={{maxWidth:"infinity",maxHeight:"infinity"}}>
    {Array.from({length:rows},(_,i)=><HStack key={String(i)} spacing={columnGap} alignment="center" frame={alignPartial?{width:cellW*columns+columnGap*(columns-1),alignment:"leading"}:{maxWidth:"infinity",alignment:"center"}}>
      {Array.from({length:Math.min(columns,visible-i*columns)},(_,j)=>{
        const item=items[i*columns+j]
        return item ? <Tile key={item.name} item={item} width={cellW} height={cellH} size={iconSize} labelSize={labelSize} tileSpacing={tileSpacing} glyphScale={glyphScale} /> :
          <Link key="repair" url={settingsURL(profile)}>
            <VStack alignment="center" spacing={tileSpacing} frame={{width:cellW,height:cellH}}>
              <ScriptIcon item={{name:"调整配置",icon:"gearshape",color:null}} customImage={null} size={iconSize} glyphScale={glyphScale} />
              <Text font={labelSize} foregroundStyle="secondaryLabel" lineLimit={1}>调整配置</Text>
            </VStack>
          </Link>
      })}
    </HStack>)}
  </VStack>
}

try { Widget.present(<LauncherWidget />) } finally { Script.exit() }
