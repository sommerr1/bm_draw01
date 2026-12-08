export type DrawingFontId = 'bazis' | 'dejavu' | 'narrow' | 'arial' | 'mono' | 'serif';

export interface DrawingFontPreset {
  id: DrawingFontId;
  label: string;
  shortLabel: string;
  internalFamily: string;
  cssFamily: string;
  regularPath: string;
  boldPath: string;
  italicPath: string;
  boldItalicPath: string;
}

export const DRAWING_FONT_PRESETS: DrawingFontPreset[] = [
  {
    id: 'dejavu',
    label: 'DejaVu Sans (по умолчанию)',
    shortLabel: 'DejaVu Sans',
    internalFamily: 'BazisDejaVu',
    cssFamily: "'BazisDejaVu', 'DejaVu Sans', sans-serif",
    regularPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    boldPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    italicPath: '/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf',
    boldItalicPath: '/usr/share/fonts/truetype/noto/NotoSans-BoldItalic.ttf',
  },
  {
    id: 'bazis',
    label: 'Базис(ГОСТ)',
    shortLabel: 'Базис(ГОСТ)',
    internalFamily: 'BazisGostOriginal',
    cssFamily: "'BazisGostOriginal', 'GOST 2.304', 'GOST type A', sans-serif",
    regularPath: 'server/fonts/gost_2.304.ttf',
    boldPath: 'server/fonts/gost_2.304_Bold.ttf',
    italicPath: 'server/fonts/gost_2.304_italic.ttf',
    boldItalicPath: 'server/fonts/gost_2.304_italic.ttf',
  },
  {
    id: 'narrow',
    label: 'Чертёжный узкий (Narrow)',
    shortLabel: 'Чертёжный узкий',
    internalFamily: 'BazisNarrow',
    cssFamily: "'BazisNarrow', 'Liberation Sans Narrow', 'Arial Narrow', sans-serif",
    regularPath: '/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Regular.ttf',
    boldPath: '/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Bold.ttf',
    italicPath: '/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Italic.ttf',
    boldItalicPath: '/usr/share/fonts/truetype/liberation/LiberationSansNarrow-BoldItalic.ttf',
  },
  {
    id: 'arial',
    label: 'Стандартный (Arial / Liberation)',
    shortLabel: 'Arial / Sans',
    internalFamily: 'BazisArial',
    cssFamily: "'BazisArial', 'Liberation Sans', Arial, sans-serif",
    regularPath: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    boldPath: '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    italicPath: '/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf',
    boldItalicPath: '/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf',
  },
  {
    id: 'mono',
    label: 'Моноширинный (табличный)',
    shortLabel: 'Моноширинный',
    internalFamily: 'BazisMono',
    cssFamily: "'BazisMono', 'Liberation Mono', 'Courier New', monospace",
    regularPath: '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf',
    boldPath: '/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf',
    italicPath: '/usr/share/fonts/truetype/liberation/LiberationMono-Italic.ttf',
    boldItalicPath: '/usr/share/fonts/truetype/liberation/LiberationMono-BoldItalic.ttf',
  },
  {
    id: 'serif',
    label: 'С засечками (Times / Serif)',
    shortLabel: 'Times / Serif',
    internalFamily: 'BazisSerif',
    cssFamily: "'BazisSerif', 'Liberation Serif', 'Times New Roman', serif",
    regularPath: '/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf',
    boldPath: '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf',
    italicPath: '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf',
    boldItalicPath: '/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf',
  },
];

export function getDrawingFontPreset(fontId?: string): DrawingFontPreset {
  return DRAWING_FONT_PRESETS.find((f) => f.id === fontId) || DRAWING_FONT_PRESETS[0];
}

export function resolveFontIdFromFamily(family?: string, fallbackId?: DrawingFontId): DrawingFontId {
  if (family) {
    const lower = family.toLowerCase();
    if (lower.includes('bazisgostoriginal') || lower.includes('gost') || lower.includes('isocp')) {
      return 'bazis';
    }
    if (lower.includes('bazisnarrow') || lower.includes('narrow')) {
      return 'narrow';
    }
    if (lower.includes('bazisarial') || lower.includes('arial') || lower.includes('liberation sans')) {
      return 'arial';
    }
    if (lower.includes('bazismono') || lower.includes('mono') || lower.includes('courier')) {
      return 'mono';
    }
    if (lower.includes('bazisserif') || lower.includes('serif') || lower.includes('times')) {
      return 'serif';
    }
    if (lower.includes('bazisdejavu') || lower.includes('dejavu')) {
      return 'dejavu';
    }
  }
  return fallbackId || 'dejavu';
}

function escapeXmlAttrSimple(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function applyFontStyleToSvg(
  svg: string,
  fontId: DrawingFontId,
  fontScale = 1,
  fontItalic = false,
): string {
  const preset = getDrawingFontPreset(fontId);
  const clampedScale = Math.min(1.6, Math.max(0.6, fontScale));
  const safeFamily = escapeXmlAttrSimple(preset.cssFamily);

  return svg.replace(/<text\b([^>]*)>/g, (_full, rawAttrs: string) => {
    let attrs = rawAttrs;

    // 1) Resolve or preserve base font-size so repeated scale changes never drift
    const baseMatch = attrs.match(/\bdata-base-font-size="([\d.]+)"/);
    const sizeMatch = attrs.match(/\bfont-size="([\d.]+)"/);
    let baseSize = baseMatch ? Number.parseFloat(baseMatch[1]) : sizeMatch ? Number.parseFloat(sizeMatch[1]) : 3.5;
    if (!Number.isFinite(baseSize) || baseSize <= 0) baseSize = 3.5;

    const nextSize = Math.max(1.2, baseSize * clampedScale).toFixed(2);

    if (!baseMatch) {
      attrs = `${attrs} data-base-font-size="${baseSize.toFixed(2)}"`;
    }

    if (sizeMatch) {
      attrs = attrs.replace(/\bfont-size="[^"]*"/, `font-size="${nextSize}"`);
    } else {
      attrs = `${attrs} font-size="${nextSize}"`;
    }

    // 2) Update or insert font-family
    if (/\bfont-family="[^"]*"/.test(attrs)) {
      attrs = attrs.replace(/\bfont-family="[^"]*"/, `font-family="${safeFamily}"`);
    } else {
      attrs = `${attrs} font-family="${safeFamily}"`;
    }

    // 3) Update or remove font-style
    if (fontItalic) {
      if (/\bfont-style="[^"]*"/.test(attrs)) {
        attrs = attrs.replace(/\bfont-style="[^"]*"/, 'font-style="italic"');
      } else {
        attrs = `${attrs} font-style="italic"`;
      }
    } else {
      attrs = attrs.replace(/\s*\bfont-style="[^"]*"/g, '');
    }

    return `<text${attrs}>`;
  });
}
