import {
  DEFAULT_TOOLBAR_ITEMS,
  MAX_TOOLBAR_ITEMS,
  normalizeToolbarPreferencesValue,
  type ToolbarToolId
} from "../contracts/preferences";
export { DEFAULT_TOOLBAR_ITEMS, MAX_TOOLBAR_ITEMS };
export type { ToolbarPreferences, ToolbarToolId } from "../contracts/preferences";

export function appendToolbarTool(
  items: readonly ToolbarToolId[],
  id: ToolbarToolId
): ToolbarToolId[] {
  return normalizeToolbarPreferencesValue({ items: [...items, id] }).items;
}
