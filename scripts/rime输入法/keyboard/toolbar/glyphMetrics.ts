// Optical centre is the alpha-weighted centre of the visible strokes, not
// the midpoint of the SF Symbol's typographic frame. Measure the exact same
// untinted raster that we display; never sample the keyboard or screen.
export const TOOLBAR_OPTICAL_DROP_PT = 2;

type Glyph = { image: UIImage; width: number; height: number; offsetY: number };
export const TOOLBAR_GLYPH_BOX_SCALE = 1.25;
const cache = new Map<string, Glyph | null>();
let cachedSize = 0;

function toolbarGlyph(name: string, size: number): Glyph | null {
  if (size !== cachedSize) { cache.clear(); cachedSize = size; }
  if (cache.has(name)) return cache.get(name) ?? null;
  let glyph: Glyph | null = null;
  try {
    const symbol = UIImage.fromSFSymbol(name)?.applySymbolConfiguration(UIImageSymbolConfiguration.pointSize(size));
    if (symbol && symbol.width > 0 && symbol.height > 0) {
      const fit = Math.min(1, size * TOOLBAR_GLYPH_BOX_SCALE / Math.max(symbol.width, symbol.height));
      const width = symbol.width * fit, height = symbol.height * fit;
      const image = symbol.renderedIn({ width, height });
      const pixels = image?.getPixelData();
      if (image && pixels) {
        const bytes = pixels.data.toUint8Array();
        let mass = 0, moment = 0;
        for (let y = 0, i = 3; y < pixels.height; y++) {
          let row = 0;
          for (let x = 0; x < pixels.width; x++, i += 4) row += bytes[i];
          mass += row;
          moment += row * (y + .5);
        }
        if (mass > 0) {
          const inkCenter = moment / mass / pixels.height;
          glyph = { image, width, height, offsetY: TOOLBAR_OPTICAL_DROP_PT + (.5 - inkCenter) * height };
        }
      }
    }
  } catch {
    // Hosts without the pixel API still get a native symbol at the shared offset.
  }
  cache.set(name, glyph);
  return glyph;
}

// Rendering (including every keypress) is a Map lookup only.
export function cachedToolbarGlyph(name: string, size: number): Glyph | null {
  return size === cachedSize ? cache.get(name) ?? null : null;
}

// Don't do synchronous graphics work while mounting the keyboard. Yield after
// each small glyph and cancel pending work the moment this toolbar disappears.
export function prepareToolbarGlyphs(names: readonly string[], size: number, publish: () => void) {
  const pending = names.filter(name => size !== cachedSize || !cache.has(name));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let index = 0;
  const step = () => {
    toolbarGlyph(pending[index++], size);
    if (index < pending.length) timer = setTimeout(step, 16);
    else { timer = undefined; publish(); }
  };
  if (pending.length) timer = setTimeout(step, 16);
  return () => { if (timer !== undefined) clearTimeout(timer); };
}
