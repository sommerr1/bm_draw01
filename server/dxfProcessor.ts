import iconv from 'iconv-lite';
import { parseDxfTextToBlocks } from '../shared/dxfCore.js';
import type { ParseDxfResponse } from '../src/types/drawing.js';

function isValidUtf8(buf: Buffer): boolean {
  const str = buf.toString('utf8');
  return !str.includes('\uFFFD');
}

function decodeBazisDxfBuffer(buffer: Buffer): {
  text: string;
  detectedEncoding: string;
  sanitizedLayers: number;
} {
  const asciiProbe = buffer.toString('latin1');
  const hasCp1251Header = /\$DWGCODEPAGE[\s\S]{0,40}ANSI_1251/i.test(asciiProbe);
  const utf8Valid = isValidUtf8(buffer);

  let detectedEncoding = 'cp1251';
  let text: string;

  if (hasCp1251Header || !utf8Valid) {
    text = iconv.decode(buffer, 'win1251');
    detectedEncoding = 'cp1251 -> UTF-8';
  } else {
    text = buffer.toString('utf8');
    detectedEncoding = 'UTF-8';
  }

  text = text.replace(
    /(\$DWGCODEPAGE\r?\n\s*3\r?\n\s*)([^\r\n]+)/gi,
    '$1UTF-8',
  );

  let sanitizedLayers = 0;
  let layerSeq = 1;
  text = text.replace(/^(\s*2\r?\n)([^\r\n]*\?{2,}[^\r\n]*)/gm, (_m, prefix, badName) => {
    sanitizedLayers += 1;
    const cleaned = badName.replace(/\?+/g, '').trim();
    return `${prefix}${cleaned ? `Layer_${cleaned}_${layerSeq++}` : `Layer_${layerSeq++}`}`;
  });

  return { text, detectedEncoding, sanitizedLayers };
}

export function parseDxfToBlocks(buffer: Buffer, filename: string): ParseDxfResponse {
  const { text, detectedEncoding, sanitizedLayers } = decodeBazisDxfBuffer(buffer);
  return parseDxfTextToBlocks(text, filename, detectedEncoding, sanitizedLayers);
}

/**
 * Generates a realistic Базис-Мебельщик DXF file encoded in cp1251
 * with $DWGCODEPAGE ANSI_1251, broken ???? layer names, an outer 420x297 frame,
 * small noise primitives, 3 furniture sketches, and 2 BOM tables.
 */
export function buildSampleBazisDxfBuffer(): Buffer {
  const lines: string[] = [];
  const add = (code: number, val: string | number) => {
    lines.push(String(code), String(val));
  };

  add(0, 'SECTION');
  add(2, 'HEADER');
  add(9, '$ACADVER');
  add(1, 'AC1015');
  add(9, '$DWGCODEPAGE');
  add(3, 'ANSI_1251');
  add(9, '$INSUNITS');
  add(70, 4);
  add(0, 'ENDSEC');

  add(0, 'SECTION');
  add(2, 'TABLES');
  add(0, 'TABLE');
  add(2, 'LAYER');
  add(0, 'LAYER');
  add(2, '????_Основная');
  add(62, 7);
  add(0, 'LAYER');
  add(2, 'Размеры');
  add(62, 5);
  add(0, 'LAYER');
  add(2, 'Кромка');
  add(62, 1);
  add(0, 'ENDTAB');
  add(0, 'ENDSEC');

  add(0, 'SECTION');
  add(2, 'ENTITIES');

  const dxfLine = (x1: number, y1: number, x2: number, y2: number, layer = 'Основная', color = 7) => {
    add(0, 'LINE');
    add(8, layer);
    add(62, color);
    add(10, x1.toFixed(2));
    add(20, y1.toFixed(2));
    add(11, x2.toFixed(2));
    add(21, y2.toFixed(2));
  };

  const dxfRect = (x: number, y: number, w: number, h: number, layer = 'Основная', color = 7) => {
    dxfLine(x, y, x + w, y, layer, color);
    dxfLine(x + w, y, x + w, y + h, layer, color);
    dxfLine(x + w, y + h, x, y + h, layer, color);
    dxfLine(x, y + h, x, y, layer, color);
  };

  const dxfCircle = (cx: number, cy: number, r: number, layer = 'Основная', color = 7) => {
    add(0, 'CIRCLE');
    add(8, layer);
    add(62, color);
    add(10, cx.toFixed(2));
    add(20, cy.toFixed(2));
    add(40, r.toFixed(2));
  };

  const dxfText = (
    x: number,
    y: number,
    h: number,
    txt: string,
    layer = 'Основная',
    color = 7,
    rot = 0,
    hAlign = 0,
  ) => {
    add(0, 'TEXT');
    add(8, layer);
    add(62, color);
    add(10, x.toFixed(2));
    add(20, y.toFixed(2));
    add(40, h.toFixed(2));
    if (rot !== 0) add(50, rot.toFixed(2));
    if (hAlign !== 0) {
      add(72, hAlign);
      add(11, x.toFixed(2));
      add(21, y.toFixed(2));
    }
    add(1, txt);
  };

  // 1. Giant outer sheet frame (420x297) -> filtered out automatically
  dxfRect(0, 0, 420, 297, '????_Основная', 7);

  // 2. Tiny dust noise (< 15x15) -> filtered out automatically
  dxfLine(12, 12, 16, 15, 'Основная', 7);
  dxfCircle(395, 280, 2.5, 'Основная', 7);

  // 3. Sketch 1: Шкаф-купе 160x180mm (with vertical 90-deg dimension on left edge)
  add(0, 'LWPOLYLINE');
  add(8, 'Основная');
  add(62, 7);
  add(70, 1);
  add(10, '20.00'); add(20, '110.00');
  add(10, '160.00'); add(20, '110.00');
  add(10, '160.00'); add(20, '275.00');
  add(10, '20.00'); add(20, '275.00');

  dxfRect(24, 114, 132, 157, 'Основная', 7);
  dxfLine(90, 114, 90, 271, 'Основная', 7);
  dxfLine(24, 240, 90, 240, 'Основная', 7);
  dxfLine(90, 210, 156, 210, 'Основная', 7);
  dxfLine(90, 165, 156, 165, 'Основная', 7);
  dxfLine(35, 195, 55, 215, 'Кромка', 1);
  dxfLine(35, 187, 48, 200, 'Кромка', 1);
  dxfCircle(84, 190, 4.5, 'Кромка', 1);
  dxfCircle(96, 190, 4.5, 'Кромка', 1);
  dxfCircle(32, 130, 3.0, 'Размеры', 5);
  dxfCircle(148, 130, 3.0, 'Размеры', 5);
  dxfLine(20, 106, 160, 106, 'Размеры', 5);
  dxfText(90, 107.5, 4.2, '1600 мм', 'Размеры', 5, 0, 1);
  // Left vertical dimension line + 90-degree rotated text
  dxfLine(16, 110, 16, 275, 'Размеры', 5);
  dxfText(14.5, 192.5, 4.2, '2400', 'Размеры', 5, 90, 1);
  dxfText(25, 278, 4.8, 'Шкаф ШК-1600 (Вид спереди)', 'Основная', 7);

  // 4. Sketch 2: Тумба ТБ-2
  dxfRect(195, 155, 95, 110, 'Основная', 7);
  dxfRect(199, 228, 87, 32, 'Основная', 7);
  dxfRect(199, 192, 87, 32, 'Основная', 7);
  dxfRect(199, 159, 87, 29, 'Основная', 7);
  dxfCircle(242, 244, 3.5, 'Кромка', 1);
  dxfCircle(242, 208, 3.5, 'Кромка', 1);
  dxfCircle(242, 173, 3.5, 'Кромка', 1);
  dxfLine(199, 159, 286, 188, 'Размеры', 5);
  dxfLine(286, 159, 199, 188, 'Размеры', 5);
  dxfText(197, 268, 4.5, 'Тумба ТБ-2', 'Основная', 7);

  // 5. Sketch 3: Присадка Ø35
  dxfRect(320, 190, 75, 75, 'Основная', 7);
  dxfCircle(348, 227, 17.5, 'Кромка', 1);
  dxfCircle(375, 212, 2.5, 'Кромка', 1);
  dxfCircle(375, 242, 2.5, 'Кромка', 1);
  dxfLine(320, 227, 395, 227, 'Размеры', 5);
  dxfLine(348, 190, 348, 265, 'Размеры', 5);
  dxfText(324, 268, 4.2, 'Присадка %%c35', 'Основная', 7);

  // 6. Table 1: Спецификация деталей
  const tx = 20;
  const ty = 22;
  const tw = 175;
  const th = 56;
  dxfRect(tx, ty, tw, th, 'Основная', 7);
  for (let r = 1; r <= 4; r++) {
    dxfLine(tx, ty + r * 11.2, tx + tw, ty + r * 11.2, 'Основная', 7);
  }
  for (const cx of [tx + 18, tx + 88, tx + 118, tx + 148]) {
    dxfLine(cx, ty, cx, ty + th, 'Основная', 7);
  }
  dxfText(tx + 3, ty + 47, 3.6, 'Поз.', 'Основная', 7);
  dxfText(tx + 22, ty + 47, 3.6, 'Наименование детали', 'Основная', 7);
  dxfText(tx + 92, ty + 47, 3.6, 'Длина', 'Основная', 7);
  dxfText(tx + 122, ty + 47, 3.6, 'Ширина', 'Основная', 7);
  dxfText(tx + 152, ty + 47, 3.6, 'Кол.', 'Основная', 7);

  dxfText(tx + 5, ty + 35.5, 3.4, '1', 'Основная', 7);
  dxfText(tx + 22, ty + 35.5, 3.4, 'Боковина левая ЛДСП 16', 'Основная', 7);
  dxfText(tx + 93, ty + 35.5, 3.4, '2384', 'Основная', 7);
  dxfText(tx + 124, ty + 35.5, 3.4, '600', 'Основная', 7);
  dxfText(tx + 156, ty + 35.5, 3.4, '2', 'Основная', 7);

  dxfText(tx + 5, ty + 24.5, 3.4, '2', 'Основная', 7);
  dxfText(tx + 22, ty + 24.5, 3.4, 'Крыша / Дно ЛДСП 16', 'Основная', 7);
  dxfText(tx + 93, ty + 24.5, 3.4, '1568', 'Основная', 7);
  dxfText(tx + 124, ty + 24.5, 3.4, '600', 'Основная', 7);
  dxfText(tx + 156, ty + 24.5, 3.4, '2', 'Основная', 7);

  dxfText(tx + 5, ty + 13.5, 3.4, '3', 'Основная', 7);
  dxfText(tx + 22, ty + 13.5, 3.4, 'Полка съемная', 'Основная', 7);
  dxfText(tx + 93, ty + 13.5, 3.4, '776', 'Основная', 7);
  dxfText(tx + 124, ty + 13.5, 3.4, '500', 'Основная', 7);
  dxfText(tx + 156, ty + 13.5, 3.4, '4', 'Основная', 7);

  dxfText(tx + 2, ty + 59, 4.2, 'Спецификация деталей', 'Основная', 7);

  // 7. Table 2: Ведомость кромления
  const kx = 220;
  const ky = 22;
  const kw = 175;
  const kh = 45;
  dxfRect(kx, ky, kw, kh, 'Основная', 7);
  for (let r = 1; r <= 3; r++) {
    dxfLine(kx, ky + r * 11.25, kx + kw, ky + r * 11.25, 'Основная', 7);
  }
  for (const cx of [kx + 72, kx + 122]) {
    dxfLine(cx, ky, cx, ky + kh, 'Основная', 7);
  }
  dxfText(kx + 4, ky + 36.5, 3.6, 'Тип кромки ПВХ', 'Основная', 7);
  dxfText(kx + 76, ky + 36.5, 3.6, 'Толщина', 'Основная', 7);
  dxfText(kx + 126, ky + 36.5, 3.6, 'Расход, м', 'Основная', 7);

  dxfText(kx + 4, ky + 25.0, 3.4, 'Дуб Галифакс', 'Основная', 7);
  dxfText(kx + 78, ky + 25.0, 3.4, '0.4 x 19 мм', 'Основная', 7);
  dxfText(kx + 132, ky + 25.0, 3.4, '18.4 м', 'Основная', 7);

  dxfText(kx + 4, ky + 13.8, 3.4, 'Дуб Галифакс', 'Основная', 7);
  dxfText(kx + 78, ky + 13.8, 3.4, '2.0 x 19 мм', 'Основная', 7);
  dxfText(kx + 132, ky + 13.8, 3.4, '12.6 м', 'Основная', 7);

  dxfText(kx + 2, ky + 48, 4.2, 'Ведомость кромления', 'Основная', 7);

  add(0, 'ENDSEC');
  add(0, 'EOF');

  const dxfUtf8 = lines.join('\r\n') + '\r\n';
  return iconv.encode(dxfUtf8, 'win1251');
}
