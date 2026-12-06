// Bounded text terminal: preserve input line structure, render common line-editing controls.
export function normalizeTerminalInput(value:string){return value.replace(/\r\n?/g,"\n")}
export function terminalInput(value:string){const text=normalizeTerminalInput(value);const size=Data.fromString(text)?.size??-1;if(size<0||size>32767||/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text))throw Error("命令过长或包含终端控制字符");return text.endsWith("\n")?text:text+"\n"}
export class TextTerminal{
 private history=""
 private line:string[]=[]
 private cursor=0
 private mode:"normal"|"esc"|"csi"|"osc"|"oscEsc"|"string"|"stringEsc"="normal"
 private control=""
 private saved=0
 clear(){this.history="";this.line=[];this.cursor=0;this.mode="normal";this.control="";this.saved=0}
 private trim(){if(this.history.length>60000)this.history=this.history.slice(-60000)}
 private put(ch:string){if(this.cursor>=60000)return;while(this.line.length<this.cursor)this.line.push(" ");this.line[this.cursor++]=ch}
 private csi(final:string){
  const args=this.control.replace(/^[?>!]/,"").split(";").map(x=>Number(x)||0),n=Math.min(60000,Math.max(1,args[0]||1))
  if(final==="K"){if(args[0]===2){this.line=[]}else if(args[0]===1){for(let i=0;i<=Math.min(this.cursor,this.line.length-1);i++)this.line[i]=" "}else this.line.length=Math.min(this.line.length,this.cursor)}
  else if(final==="G"||final==="\x60")this.cursor=n-1
  else if(final==="C")this.cursor=Math.min(60000,this.cursor+n)
  else if(final==="D")this.cursor=Math.max(0,this.cursor-n)
  else if(final==="P")this.line.splice(this.cursor,n)
  else if(final==="X"){for(let i=this.cursor;i<Math.min(this.cursor+n,this.line.length);i++)this.line[i]=" "}
  else if(final==="s")this.saved=this.cursor
  else if(final==="u")this.cursor=this.saved
 }
 append(value:string){
  for(const ch of value){
   if(this.mode==="osc"||this.mode==="string"){if(ch==="\x07"&&this.mode==="osc")this.mode="normal";else if(ch==="\x1b")this.mode=this.mode==="osc"?"oscEsc":"stringEsc";continue}
   if(this.mode==="oscEsc"||this.mode==="stringEsc"){this.mode=ch==="\\"?"normal":this.mode==="oscEsc"?"osc":"string";continue}
   if(this.mode==="esc"){this.mode="normal";if(ch==="["){this.mode="csi";this.control=""}else if(ch==="]")this.mode="osc";else if(["P","_","^","X"].includes(ch))this.mode="string";else if(ch==="7")this.saved=this.cursor;else if(ch==="8")this.cursor=this.saved;continue}
   if(this.mode==="csi"){const code=ch.charCodeAt(0);if(code>=0x40&&code<=0x7e){this.csi(ch);this.mode="normal"}else if(code>=0x20&&code<=0x3f&&this.control.length<128)this.control+=ch;else this.mode="normal";continue}
   if(ch==="\x1b"){this.mode="esc";continue}
   if(ch==="\r"){this.cursor=0;continue}
   if(ch==="\n"){this.history+=this.line.join("").trimEnd()+"\n";this.trim();this.line=[];this.cursor=0;continue}
   if(ch==="\b"){this.cursor=Math.max(0,this.cursor-1);continue}
   if(ch==="\t"){const next=Math.min(60000,(Math.floor(this.cursor/8)+1)*8);while(this.cursor<next)this.put(" ");continue}
   if(ch.charCodeAt(0)<32||ch.charCodeAt(0)===127)continue
   this.put(ch)
  }
  return this.snapshot()
 }
 snapshot(){return (this.history+this.line.join("").trimEnd()).slice(-60000)}
}
export function textTerminalSelfTest(){
 const checks:{name:string,ok:boolean}[]=[];const t=(name:string,ok:boolean)=>checks.push({name,ok})
 t("preserve_multiline",terminalInput("cd /tmp\r\numask 077\r\nA=x \\\r\n  B=y")==="cd /tmp\numask 077\nA=x \\\n  B=y\n")
 t("preserve_trailing_newline",terminalInput("one\n\n")==="one\n\n")
 t("empty_enter",terminalInput("")==="\n")
 let denied=false;try{terminalInput("a\x1bb")}catch{denied=true}t("reject_embedded_escape",denied)
 denied=false;try{terminalInput("中".repeat(11000))}catch{denied=true}t("bound_utf8_bytes",denied)
 t("reject_other_controls",[8,11,12,21,22,26,127,155].every(c=>{try{terminalInput("abc"+String.fromCharCode(c)+"def");return false}catch{return true}}))
 t("preserve_tabs_and_lines",terminalInput("a\tb\r\nc")==="a\tb\nc\n")
 const r=new TextTerminal()
 t("normal_lines",r.append("a\r\nb\r\n")==="a\nb\n")
 r.clear();t("carriage_return",r.append("long prompt      \rshort\x1b[K")==="short")
 r.clear();t("backspace",r.append("ab\bC")==="aC")
 r.clear();r.append("abc\x1b[");t("split_ansi",r.append("2DXY")==="aXY")
 r.clear();r.append("x\x1b]0;secret title");t("osc_ignored",r.append("\x1b\\y")==="xy")
 r.clear();t("bounded_history",r.append("0123456789\n".repeat(7000)).length===60000)
 return {ok:checks.every(x=>x.ok),passed:checks.filter(x=>x.ok).length,checks}
}
