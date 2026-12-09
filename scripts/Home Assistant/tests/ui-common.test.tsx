import { roomSymbol, deviceTone, ui, layout } from "../ui-common";

export function visualTests() {
  return {
    visualRoomSymbols: roomSymbol("厨房") === "fork.knife" && roomSymbol("客厅") === "sofa.fill",
    visualInactiveNeutral:
      deviceTone("light", false, false) === "neutral" &&
      deviceTone("light", true, true) === "neutral",
    visualActiveSemantics:
      deviceTone("light", true, false) === "warn" &&
      deviceTone("media_player", true, false) === "purple",
    visualPaletteAdaptive: Object.values(ui).every((x) => x.light !== x.dark),
    visualLayoutRhythm:
      layout.sectionGap === 2 * layout.cardGap &&
      layout.pageInset === layout.sectionGap &&
      layout.controlSize >= 44,
  };
}
