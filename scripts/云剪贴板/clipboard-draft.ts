export function canApplyImport(startRevision:number,currentRevision:number,startContext:number,currentContext:number,active:boolean){return active&&startRevision===currentRevision&&startContext===currentContext;}

// Native bridge callbacks may deliver null/undefined despite their declared types.
export function inputText(value:unknown):string {return typeof value==="string"?value:"";}
export function clipboardText(value:unknown):string|null {return typeof value==="string"&&value.length>0?value:null;}
