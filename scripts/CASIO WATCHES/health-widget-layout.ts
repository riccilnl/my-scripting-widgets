// Deterministic point budget. Reserve 16 pt per edge for system widget margins.
export function layout(family:string,width:number,height:number){
  const small=family==="systemSmall", large=family==="systemLarge"||family.startsWith("systemExtraLarge");
  const w=Math.max(1,Math.floor((Number.isFinite(width)&&width>0?width:small?155:329)-32));
  const h=Math.max(1,Math.floor((Number.isFinite(height)&&height>0?height:large?345:155)-32));
  const scale=Math.min(1.2,Math.max(.65,Math.min(w/(small?123:297),h/(large?313:123))));
  const gap=Math.max(3,Math.floor(6*scale)),head=Math.floor(16*scale),foot=Math.floor(13*scale);
  const body=Math.max(1,h-head-foot-gap*2);
  const mode=small||w<180?"small":large&&body>=170?"large":"medium";
  const label=Math.max(9,Math.floor(11*scale)),hero=Math.max(20,Math.floor((mode==="small"?33:38)*scale));
  const colGap=gap*2, left=Math.floor((w-colGap)*.56),right=w-colGap-left;
  const heroH=mode==="large"?Math.floor(body*.29):body;
  const metricH=mode==="large"?Math.floor(body*.23):body;
  const chartH=mode==="large"?Math.max(1,body-heroH-metricH-gap*2):0;
  const goalH=Math.floor(19*scale);
  const smallMain=Math.max(1,body-goalH-Math.floor(15*scale)-gap*2);
  return {mode,w,h,scale,gap,head,foot,body,label,hero,colGap,left,right,heroH,metricH,chartH,goalH,smallMain};
}
export type WidgetLayout=ReturnType<typeof layout>
