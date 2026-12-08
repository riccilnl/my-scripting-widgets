// 自动导入只更新未编辑的草稿；同一次剪贴板变化只处理一次。
export function canAutoImport(value:string,imported:string|null,lastCount:number|null,count:number){return lastCount!==count&&(value===""||value===imported);}
export function canApplyImport(startRevision:number,currentRevision:number,startContext:number,currentContext:number,active:boolean){return active&&startRevision===currentRevision&&startContext===currentContext;}
