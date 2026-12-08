import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';
import {
  DRAWING_FONT_PRESETS,
  resolveFontIdFromFamily,
  type DrawingFontId,
} from '../shared/drawingFonts.js';
import type { ExportPdfPayload, SheetFormat, SheetOrientation } from '../src/types/drawing.js';

const PT_PER_MM = 72 / 25.4;

function resolveServerFontPath(fontPath: string): string {
  return path.isAbsolute(fontPath) ? fontPath : path.resolve(process.cwd(), fontPath);
}

export function getPageDimensionsMm(
  format: SheetFormat,
  orientation: SheetOrientation,
): { widthMm: number; heightMm: number } {
  const base =
    format === 'A3'
      ? { w: 297, h: 420 }
      : { w: 210, h: 297 };

  if (orientation === 'landscape') {
    return { widthMm: base.h, heightMm: base.w };
  }
  return { widthMm: base.w, heightMm: base.h };
}

export async function bakePagesToPdfBuffer(payload: ExportPdfPayload): Promise<Buffer> {
  if (!payload.pages || payload.pages.length === 0) {
    throw new Error('Список листов для экспорта в PDF пуст.');
  }

  const firstSize = getPageDimensionsMm(payload.pages[0].format, payload.pages[0].orientation);

  const doc = new PDFDocument({
    size: [firstSize.widthMm * PT_PER_MM, firstSize.heightMm * PT_PER_MM],
    margin: 0,
    autoFirstPage: true,
    info: {
      Title: payload.projectName || 'Сборочные чертежи DXF',
      Creator: 'Базис-Компоновщик',
    },
  });

  const registeredFonts = new Map<
    DrawingFontId,
    { regular?: string; bold?: string; italic?: string; boldItalic?: string }
  >();
  for (const preset of DRAWING_FONT_PRESETS) {
    const entry: { regular?: string; bold?: string; italic?: string; boldItalic?: string } = {};
    const regPath = resolveServerFontPath(preset.regularPath);
    const boldPath = resolveServerFontPath(preset.boldPath);
    const italicPath = resolveServerFontPath(preset.italicPath);
    const boldItalicPath = resolveServerFontPath(preset.boldItalicPath);

    if (fs.existsSync(regPath)) {
      const regName = `font_${preset.id}_regular`;
      doc.registerFont(regName, regPath);
      entry.regular = regName;
    }
    if (fs.existsSync(boldPath)) {
      const boldName = `font_${preset.id}_bold`;
      doc.registerFont(boldName, boldPath);
      entry.bold = boldName;
    }
    if (fs.existsSync(italicPath)) {
      const italicName = `font_${preset.id}_italic`;
      doc.registerFont(italicName, italicPath);
      entry.italic = italicName;
    }
    if (fs.existsSync(boldItalicPath)) {
      const boldItalicName = `font_${preset.id}_bold_italic`;
      doc.registerFont(boldItalicName, boldItalicPath);
      entry.boldItalic = boldItalicName;
    }
    registeredFonts.set(preset.id, entry);
  }

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  payload.pages.forEach((page, pageIndex) => {
    const { widthMm, heightMm } = getPageDimensionsMm(page.format, page.orientation);
    const pageW = widthMm * PT_PER_MM;
    const pageH = heightMm * PT_PER_MM;

    if (pageIndex > 0) {
      doc.addPage({ size: [pageW, pageH], margin: 0 });
    }

    // Crisp white paper background
    doc.rect(0, 0, pageW, pageH).fill('#FFFFFF');

    for (const block of page.blocks) {
      const xPt = block.xMm * PT_PER_MM;
      const yPt = block.yMm * PT_PER_MM;
      const wPt = Math.max(1, block.widthMm * PT_PER_MM);
      const hPt = Math.max(1, block.heightMm * PT_PER_MM);

      doc.save();
      doc.translate(xPt, yPt);
      if (Math.abs(block.rotationDeg) > 0.01) {
        doc.rotate(block.rotationDeg, { origin: [0, 0] });
      }

      SVGtoPDF(doc, block.svg, 0, 0, {
        width: wPt,
        height: hPt,
        preserveAspectRatio: 'none',
        fontCallback: (family, bold, italic) => {
          const resolvedId = resolveFontIdFromFamily(family, payload.fontId);
          const wantItalic = italic || Boolean(payload.fontItalic);
          const pair = registeredFonts.get(resolvedId) || registeredFonts.get('dejavu');
          if (bold && wantItalic && pair?.boldItalic) return pair.boldItalic;
          if (wantItalic && pair?.italic) return pair.italic;
          if (bold && pair?.bold) return pair.bold;
          if (pair?.regular) return pair.regular;
          const fallback = registeredFonts.get('dejavu');
          if (bold && wantItalic && fallback?.boldItalic) return fallback.boldItalic;
          if (wantItalic && fallback?.italic) return fallback.italic;
          if (bold && fallback?.bold) return fallback.bold;
          if (fallback?.regular) return fallback.regular;
          return 'Helvetica';
        },
      });

      doc.restore();
    }
  });

  doc.end();
  return donePromise;
}
