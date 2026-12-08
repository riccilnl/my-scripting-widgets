import { canAutoImport, canApplyImport } from "../clipboard-draft";
export function clipboardImportRegression(){return {
 firstImport:canAutoImport("",null,null,0),
 newClipboard:canAutoImport("old","old",1,2),
 preserveEdits:!canAutoImport("edited","old",1,2),
 noDuplicateAfterSave:!canAutoImport("",null,2,2),
 noDuplicateAfterClear:!canAutoImport("",null,2,2),
 editedDuringRead:!canApplyImport(1,2,3,3,true),
 switchedRoomDuringRead:!canApplyImport(1,1,3,4,true),
 closedDuringRead:!canApplyImport(1,1,3,3,false),
 stableRead:canApplyImport(1,1,3,3,true)
};}
