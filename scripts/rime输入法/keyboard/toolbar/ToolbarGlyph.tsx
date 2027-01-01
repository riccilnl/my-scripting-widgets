import { Image, ZStack } from "scripting";
import { cachedToolbarGlyph, TOOLBAR_GLYPH_BOX_SCALE, TOOLBAR_OPTICAL_DROP_PT } from "./glyphMetrics";

export function ToolbarGlyph({ name, size, x }: { name: string; size: number; x: number }) {
  const glyph = cachedToolbarGlyph(name, size);
  const side = size * TOOLBAR_GLYPH_BOX_SCALE;
  return (
    <ZStack frame={{ width: side, height: side, alignment: "center" }} allowsHitTesting={false}>
      {glyph
        ? <Image image={glyph.image} renderingMode="template" resizable
            frame={{ width: glyph.width, height: glyph.height }}
            offset={{ x, y: glyph.offsetY }} />
        : <Image systemName={name} font={size} offset={{ x, y: TOOLBAR_OPTICAL_DROP_PT }} />}
    </ZStack>
  );
}
