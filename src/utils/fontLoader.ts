import { getDrawingFontPreset, type DrawingFontId } from '../../shared/drawingFonts';

const fontStyleCache = new Map<string, Promise<string>>();

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function ensureDrawingFontLoaded(
  fontId: DrawingFontId,
  italic = false,
): Promise<string> {
  const cacheKey = `${fontId}:${italic ? 'italic' : 'normal'}`;
  const existing = fontStyleCache.get(cacheKey);
  if (existing) return existing;

  const preset = getDrawingFontPreset(fontId);

  const promise = (async () => {
    try {
      const res = await fetch(`/api/fonts/${preset.id}${italic ? '?style=italic' : ''}`);
      if (!res.ok) return '';
      const buffer = await res.arrayBuffer();

      // Register in document.fonts for inline SVG previews & Block Editor
      if (typeof FontFace !== 'undefined' && typeof document !== 'undefined') {
        try {
          const face = new FontFace(preset.internalFamily, buffer, {
            style: italic ? 'italic' : 'normal',
            weight: '400',
          });
          const loaded = await face.load();
          document.fonts.add(loaded);
        } catch {
          // Ignore duplicate or unsupported FontFace errors
        }
      }

      const b64 = arrayBufferToBase64(buffer);
      const styleDecl = italic ? 'italic' : 'normal';
      return `<style>@font-face{font-family:'${preset.internalFamily}';font-style:${styleDecl};src:url(data:font/ttf;base64,${b64}) format('truetype');}</style>`;
    } catch {
      return '';
    }
  })();

  fontStyleCache.set(cacheKey, promise);
  return promise;
}

export async function injectFontFaceForSvgBlob(
  svg: string,
  fontId: DrawingFontId,
  italic = false,
): Promise<string> {
  if (!svg.includes('<text')) return svg;
  const styleTag = await ensureDrawingFontLoaded(fontId, italic);
  if (!styleTag) return svg;
  return svg.replace(/(<svg\b[^>]*>)/i, `$1${styleTag}`);
}
