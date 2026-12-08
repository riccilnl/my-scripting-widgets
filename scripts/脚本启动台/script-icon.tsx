import { Image, Text, ZStack, RoundedRectangle, Circle, type Color } from "scripting"
import type { WidgetScriptItem } from "./shared"
import { readCustomIcon } from "./icon-cache"

// Keep white glyphs legible without switching glyph colors.
function luminance(rgb: number[]): number{return rgb.reduce((sum,v,i)=>{const x=v/255;return sum+[0.2126,0.7152,0.0722][i]*(x<=0.04045?x/12.92:Math.pow((x+0.055)/1.055,2.4))},0)}
function shade(raw: string | null): string{if(!raw)return "#696970";const rgb=/^#[0-9a-f]{6}$/i.test(raw)?[1,3,5].map(i=>parseInt(raw.slice(i,i+2),16)):raw.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i)?.slice(1,4).map(Number);if(!rgb||rgb.some(v=>v>255))return "#696970";if(luminance(rgb)<=0.18)return raw;let lo=0,hi=1;for(let i=0;i<12;i++){const mid=(lo+hi)/2;if(luminance(rgb.map(v=>Math.floor(v*mid)))<=0.18)lo=mid;else hi=mid}return "#"+rgb.map(v=>Math.floor(v*lo).toString(16).padStart(2,"0")).join("")}

export function ScriptIcon({ item, size, monochrome = false, circular = false, glyphScale = 0.43, customImage }: {
  item: WidgetScriptItem; size: number; monochrome?: boolean; circular?: boolean; glyphScale?: number; customImage?: UIImage | null
}) {
  // Lock-screen accessories remain monochrome and retain the SF symbol fallback.
  const image = monochrome ? null : customImage === undefined ? readCustomIcon(item.name) : customImage
  if (image) return <Image image={image} resizable frame={{width:size,height:size}} clipShape={{type:"rect",cornerRadius:Math.round(size*0.23)}} />
  const color = (monochrome ? "clear" : shade(item.color)) as Color
  const foreground = monochrome ? "label" : "white"
  const font = Math.max(10, Math.round(size * glyphScale))
  const bg = circular ? <Circle fill={color} /> : <RoundedRectangle cornerRadius={Math.round(size*0.23)} style="continuous" fill={color} />
  return <ZStack frame={{ width: size, height: size }} alignment="center">
    {bg}
    {item.icon ? <Image systemName={item.icon} font={font} foregroundStyle={foreground} symbolRenderingMode="monochrome" /> :
      <Text font={font} fontWeight="semibold" foregroundStyle={foreground}>{Array.from(item.name.trim())[0] || "?"}</Text>}
  </ZStack>
}
