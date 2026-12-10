// 自动导入只更新未编辑的草稿；同一次剪贴板变化只处理一次。
export function canAutoImport(value:string,imported:string|null,lastCount:number|null,count:number){return lastCount!==count&&(value===""||value===imported);}
export function canApplyImport(startRevision:number,currentRevision:number,startContext:number,currentContext:number,active:boolean){return active&&startRevision===currentRevision&&startContext===currentContext;}

// Native bridge callbacks may deliver null/undefined despite their declared types.
export function inputText(value:unknown):string {return typeof value==="string"?value:"";}
export function clipboardText(value:unknown):string|null {return typeof value==="string"&&value.length>0?value:null;}
