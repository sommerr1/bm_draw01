import type { BlockKind, ParsedBlock, ParseDxfResponse } from '../src/types/drawing.js';

export const MERGE_GAP_MM = 4.5;
export const MAX_FRAME_WIDTH_MM = 400.0;
export const MAX_FRAME_HEIGHT_MM = 280.0;
export const MIN_CLUSTER_WIDTH_MM = 15.0;
export const MIN_CLUSTER_HEIGHT_MM = 15.0;
export const TABLE_HV_THRESHOLD = 0.85;

export interface Point2D {
  x: number;
  y: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

type Segment = { x1: number; y1: number; x2: number; y2: number };
type TextAnchor = 'start' | 'middle' | 'end';
type TextVAlign = 'baseline' | 'middle' | 'top';

type Primitive =
  | {
      type: 'line';
      layer: string;
      color: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      bbox: BBox;
    }
  | {
      type: 'polyline';
      layer: string;
      color: string;
      points: Point2D[];
      closed: boolean;
      bbox: BBox;
    }
  | {
      type: 'circle';
      layer: string;
      color: string;
      cx: number;
      cy: number;
      r: number;
      bbox: BBox;
    }
  | {
      type: 'arc';
      layer: string;
      color: string;
      cx: number;
      cy: number;
      r: number;
      startAngleDeg: number;
      endAngleDeg: number;
      points: Point2D[];
      bbox: BBox;
    }
  | {
      type: 'text';
      layer: string;
      color: string;
      x: number;
      y: number;
      height: number;
      rotationDeg: number;
      anchor: TextAnchor;
      vAlign: TextVAlign;
      text: string;
      bbox: BBox;
      renderBBox: BBox;
    };

interface RawTag {
  code: number;
  value: string;
}

interface RawEntity {
  type: string;
  tags: RawTag[];
}

const ACI_COLORS: Record<number, string> = {
  1: '#B91C1C',
  2: '#B45309',
  3: '#15803D',
  4: '#0E7490',
  5: '#1D4ED8',
  6: '#9333EA',
  7: '#111827',
  8: '#475569',
  9: '#64748B',
};

function aciToHex(aci?: number): string {
  if (aci === undefined || aci === null) return '#111827';
  const abs = Math.abs(aci);
  if (ACI_COLORS[abs]) return ACI_COLORS[abs];
  if (abs >= 250) return '#334155';
  return '#111827';
}

function parseTags(dxfText: string): RawTag[] {
  const lines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const tags: RawTag[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const codeStr = lines[i].trim();
    if (codeStr === '') continue;
    const code = Number.parseInt(codeStr, 10);
    if (Number.isNaN(code)) continue;
    tags.push({ code, value: lines[i + 1] });
  }
  return tags;
}

function getTagValue(tags: RawTag[], code: number): string | undefined {
  for (const t of tags) {
    if (t.code === code) return t.value.trim();
  }
  return undefined;
}

function getTagFloat(tags: RawTag[], code: number, fallback = 0): number {
  const v = getTagValue(tags, code);
  if (v === undefined) return fallback;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function getTagInt(tags: RawTag[], code: number, fallback = 0): number {
  const v = getTagValue(tags, code);
  if (v === undefined) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function cleanDxfText(raw: string): string {
  let s = raw;
  s = s.replace(/\\P/gi, '\n');
  s = s.replace(/\\[A-Za-z][^;]*;/g, '');
  s = s.replace(/[{}]/g, '');
  s = s.replace(/%%[cC]/g, 'Ø');
  s = s.replace(/%%[dD]/g, '°');
  s = s.replace(/%%[pP]/g, '±');
  s = s.replace(/%%[uUoO]/g, '');
  s = s.replace(/\\~/g, ' ');
  return s.trim();
}

function sanitizeLayerName(name: string | undefined, fallbackIdx: number): string {
  if (!name) return `Layer_${fallbackIdx}`;
  const cleaned = name.replace(/[\x00-\x1f]/g, '').trim();
  if (!cleaned || /\?{2,}/.test(cleaned)) {
    return `Layer_${fallbackIdx}`;
  }
  return cleaned;
}

function computePointsBBox(points: Point2D[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function computeRotatedTextBBox(
  x: number,
  y: number,
  height: number,
  text: string,
  rotationDeg: number,
  anchor: TextAnchor,
  vAlign: TextVAlign,
  extraPad = 0,
): BBox {
  const lines = text.split('\n');
  const maxChars = Math.max(1, ...lines.map((l) => l.length));
  const estW = Math.max(height * 0.7, maxChars * height * (extraPad > 0 ? 0.72 : 0.56));
  const lineBlockH = lines.length * height * 1.15;

  let localMinX = 0;
  let localMaxX = estW;
  if (anchor === 'middle') {
    localMinX = -estW / 2;
    localMaxX = estW / 2;
  } else if (anchor === 'end') {
    localMinX = -estW;
    localMaxX = 0;
  }

  let localMinY = -height * 0.2;
  let localMaxY = lineBlockH;
  if (vAlign === 'middle') {
    localMinY = -lineBlockH / 2 - height * 0.15;
    localMaxY = lineBlockH / 2 + height * 0.15;
  } else if (vAlign === 'top') {
    localMinY = -lineBlockH;
    localMaxY = height * 0.2;
  }

  localMinX -= extraPad;
  localMaxX += extraPad;
  localMinY -= extraPad;
  localMaxY += extraPad;

  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const corners: Point2D[] = [
    { x: localMinX, y: localMinY },
    { x: localMaxX, y: localMinY },
    { x: localMaxX, y: localMaxY },
    { x: localMinX, y: localMaxY },
  ].map((c) => ({
    x: x + c.x * cos - c.y * sin,
    y: y + c.x * sin + c.y * cos,
  }));

  return computePointsBBox(corners);
}

function bulgeToArcPoints(p1: Point2D, p2: Point2D, bulge: number, steps = 14): Point2D[] {
  if (Math.abs(bulge) < 1e-6) return [p2];
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return [p2];

  const theta = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < 1e-9) return [p2];

  const radius = Math.abs(chord / (2 * sinHalf));
  const d = (chord / 2) / Math.tan(theta / 2);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const cx = midX + nx * d;
  const cy = midY + ny * d;

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const pts: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const a = startAngle + (theta * i) / steps;
    pts.push({
      x: cx + radius * Math.cos(a),
      y: cy + radius * Math.sin(a),
    });
  }
  return pts;
}

function sampleArcPoints(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  segments = 24,
): Point2D[] {
  let start = startDeg;
  let end = endDeg;
  while (end < start) end += 360;
  const sweep = end - start;
  const count = Math.max(6, Math.ceil((sweep / 360) * segments));
  const pts: Point2D[] = [];
  for (let i = 0; i <= count; i++) {
    const rad = ((start + (sweep * i) / count) * Math.PI) / 180;
    pts.push({ x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) });
  }
  return pts;
}

function transformPoint(
  p: Point2D,
  insertX: number,
  insertY: number,
  scaleX: number,
  scaleY: number,
  rotationDeg: number,
): Point2D {
  const sx = p.x * scaleX;
  const sy = p.y * scaleY;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: insertX + sx * cos - sy * sin,
    y: insertY + sx * sin + sy * cos,
  };
}

function transformPrimitive(
  prim: Primitive,
  tx: number,
  ty: number,
  sx: number,
  sy: number,
  rotDeg: number,
): Primitive {
  const tp = (p: Point2D) => transformPoint(p, tx, ty, sx, sy, rotDeg);
  switch (prim.type) {
    case 'line': {
      const a = tp({ x: prim.x1, y: prim.y1 });
      const b = tp({ x: prim.x2, y: prim.y2 });
      return {
        ...prim,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        bbox: computePointsBBox([a, b]),
      };
    }
    case 'polyline': {
      const pts = prim.points.map(tp);
      return { ...prim, points: pts, bbox: computePointsBBox(pts) };
    }
    case 'circle': {
      const c = tp({ x: prim.cx, y: prim.cy });
      const r = prim.r * Math.max(Math.abs(sx), Math.abs(sy));
      return {
        ...prim,
        cx: c.x,
        cy: c.y,
        r,
        bbox: { minX: c.x - r, minY: c.y - r, maxX: c.x + r, maxY: c.y + r },
      };
    }
    case 'arc': {
      const pts = prim.points.map(tp);
      const c = tp({ x: prim.cx, y: prim.cy });
      const r = prim.r * Math.max(Math.abs(sx), Math.abs(sy));
      return {
        ...prim,
        cx: c.x,
        cy: c.y,
        r,
        startAngleDeg: prim.startAngleDeg + rotDeg,
        endAngleDeg: prim.endAngleDeg + rotDeg,
        points: pts,
        bbox: computePointsBBox(pts),
      };
    }
    case 'text': {
      const pos = tp({ x: prim.x, y: prim.y });
      const h = prim.height * Math.abs(sy);
      const nextRot = prim.rotationDeg + rotDeg;
      const padM = Math.max(1.2, h * 0.45);
      return {
        ...prim,
        x: pos.x,
        y: pos.y,
        height: h,
        rotationDeg: nextRot,
        bbox: computeRotatedTextBBox(pos.x, pos.y, h, prim.text, nextRot, prim.anchor, prim.vAlign, 0),
        renderBBox: computeRotatedTextBBox(pos.x, pos.y, h, prim.text, nextRot, prim.anchor, prim.vAlign, padM),
      };
    }
  }
}

export function parseDxfTextToBlocks(
  dxfText: string,
  filename: string,
  detectedEncoding: string,
  sanitizedLayers: number,
): ParseDxfResponse {
  const warnings: string[] = [];
  const tags = parseTags(dxfText);

  if (tags.length === 0) {
    throw new Error('Файл DXF пуст или имеет поврежденную структуру тегов (нет пар код/значение).');
  }

  const layerColors = new Map<string, string>();
  const blocksMap = new Map<string, { basePoint: Point2D; entities: RawEntity[] }>();
  const modelEntities: RawEntity[] = [];

  let i = 0;
  let currentSection = '';
  let fallbackLayerIdx = 1;

  while (i < tags.length) {
    const tag = tags[i];
    if (tag.code === 0 && tag.value.trim() === 'SECTION') {
      const next = tags[i + 1];
      if (next && next.code === 2) {
        currentSection = next.value.trim().toUpperCase();
        i += 2;
        continue;
      }
    }
    if (tag.code === 0 && tag.value.trim() === 'ENDSEC') {
      currentSection = '';
      i += 1;
      continue;
    }

    if (currentSection === 'TABLES') {
      if (tag.code === 0 && tag.value.trim() === 'LAYER') {
        i += 1;
        const layerTags: RawTag[] = [];
        while (i < tags.length && tags[i].code !== 0) {
          layerTags.push(tags[i]);
          i += 1;
        }
        const rawName = getTagValue(layerTags, 2);
        const name = sanitizeLayerName(rawName, fallbackLayerIdx++);
        const colorCode = getTagInt(layerTags, 62, 7);
        layerColors.set(name, aciToHex(colorCode));
        continue;
      }
    }

    if (currentSection === 'BLOCKS') {
      if (tag.code === 0 && tag.value.trim() === 'BLOCK') {
        i += 1;
        const headerTags: RawTag[] = [];
        while (i < tags.length && tags[i].code !== 0) {
          headerTags.push(tags[i]);
          i += 1;
        }
        const blockName = getTagValue(headerTags, 2) || '';
        const basePoint: Point2D = {
          x: getTagFloat(headerTags, 10, 0),
          y: getTagFloat(headerTags, 20, 0),
        };
        const blockEntities: RawEntity[] = [];

        while (i < tags.length) {
          if (tags[i].code === 0 && tags[i].value.trim() === 'ENDBLK') {
            i += 1;
            while (i < tags.length && tags[i].code !== 0) i += 1;
            break;
          }
          if (tags[i].code === 0) {
            const eType = tags[i].value.trim().toUpperCase();
            i += 1;
            const eTags: RawTag[] = [];
            while (i < tags.length && tags[i].code !== 0) {
              eTags.push(tags[i]);
              i += 1;
            }
            blockEntities.push({ type: eType, tags: eTags });
            continue;
          }
          i += 1;
        }

        if (blockName) {
          blocksMap.set(blockName, { basePoint, entities: blockEntities });
        }
        continue;
      }
    }

    if (currentSection === 'ENTITIES') {
      if (tag.code === 0) {
        const eType = tags[i].value.trim().toUpperCase();
        i += 1;
        const eTags: RawTag[] = [];
        while (i < tags.length && tags[i].code !== 0) {
          eTags.push(tags[i]);
          i += 1;
        }
        if (eType === 'POLYLINE') {
          const vertices: RawEntity[] = [];
          while (i < tags.length) {
            if (tags[i].code === 0) {
              const subType = tags[i].value.trim().toUpperCase();
              if (subType === 'SEQEND') {
                i += 1;
                while (i < tags.length && tags[i].code !== 0) i += 1;
                break;
              }
              if (subType === 'VERTEX') {
                i += 1;
                const vTags: RawTag[] = [];
                while (i < tags.length && tags[i].code !== 0) {
                  vTags.push(tags[i]);
                  i += 1;
                }
                vertices.push({ type: 'VERTEX', tags: vTags });
                continue;
              }
              break;
            }
            i += 1;
          }
          for (const v of vertices) {
            const vx = getTagValue(v.tags, 10);
            const vy = getTagValue(v.tags, 20);
            const bulge = getTagValue(v.tags, 42);
            if (vx !== undefined && vy !== undefined) {
              eTags.push({ code: 10, value: vx });
              eTags.push({ code: 20, value: vy });
              if (bulge !== undefined) eTags.push({ code: 42, value: bulge });
            }
          }
        }
        modelEntities.push({ type: eType, tags: eTags });
        continue;
      }
    }

    i += 1;
  }

  function convertEntity(entity: RawEntity, depth = 0): Primitive[] {
    if (depth > 5) return [];
    const eType = entity.type;
    const t = entity.tags;

    if (getTagInt(t, 67, 0) === 1) return [];

    const layer = sanitizeLayerName(getTagValue(t, 8), 1);
    const aciVal = getTagValue(t, 62);
    const color =
      aciVal !== undefined
        ? aciToHex(Number.parseInt(aciVal, 10))
        : layerColors.get(layer) || '#111827';

    if (eType === 'LINE') {
      const x1 = getTagFloat(t, 10);
      const y1 = getTagFloat(t, 20);
      const x2 = getTagFloat(t, 11);
      const y2 = getTagFloat(t, 21);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
        return [];
      }
      if (Math.hypot(x2 - x1, y2 - y1) < 1e-4) return [];
      return [
        {
          type: 'line',
          layer,
          color,
          x1,
          y1,
          x2,
          y2,
          bbox: {
            minX: Math.min(x1, x2),
            minY: Math.min(y1, y2),
            maxX: Math.max(x1, x2),
            maxY: Math.max(y1, y2),
          },
        },
      ];
    }

    if (eType === 'LWPOLYLINE' || eType === 'POLYLINE') {
      const rawVerts: Array<{ x: number; y: number; bulge: number }> = [];
      let curX: number | null = null;
      let curY: number | null = null;
      let curBulge = 0;

      for (const tag of t) {
        if (tag.code === 10) {
          if (curX !== null && curY !== null) {
            rawVerts.push({ x: curX, y: curY, bulge: curBulge });
            curBulge = 0;
          }
          curX = Number.parseFloat(tag.value);
          curY = null;
        } else if (tag.code === 20) {
          curY = Number.parseFloat(tag.value);
        } else if (tag.code === 42) {
          curBulge = Number.parseFloat(tag.value) || 0;
        }
      }
      if (curX !== null && curY !== null) {
        rawVerts.push({ x: curX, y: curY, bulge: curBulge });
      }
      if (rawVerts.length < 2) return [];

      const closed = (getTagInt(t, 70, 0) & 1) === 1;
      const pts: Point2D[] = [{ x: rawVerts[0].x, y: rawVerts[0].y }];
      for (let idx = 0; idx < rawVerts.length - 1; idx++) {
        const a = rawVerts[idx];
        const b = rawVerts[idx + 1];
        if (Math.abs(a.bulge) > 1e-6) {
          pts.push(...bulgeToArcPoints(a, b, a.bulge));
        } else {
          pts.push({ x: b.x, y: b.y });
        }
      }
      if (closed && rawVerts.length > 2) {
        const last = rawVerts[rawVerts.length - 1];
        const first = rawVerts[0];
        if (Math.abs(last.bulge) > 1e-6) {
          pts.push(...bulgeToArcPoints(last, first, last.bulge));
        }
      }

      return [
        {
          type: 'polyline',
          layer,
          color,
          points: pts,
          closed,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'CIRCLE') {
      const cx = getTagFloat(t, 10);
      const cy = getTagFloat(t, 20);
      const r = Math.abs(getTagFloat(t, 40));
      if (r < 1e-4) return [];
      return [
        {
          type: 'circle',
          layer,
          color,
          cx,
          cy,
          r,
          bbox: { minX: cx - r, minY: cy - r, maxX: cx + r, maxY: cy + r },
        },
      ];
    }

    if (eType === 'ARC') {
      const cx = getTagFloat(t, 10);
      const cy = getTagFloat(t, 20);
      const r = Math.abs(getTagFloat(t, 40));
      const startDeg = getTagFloat(t, 50, 0);
      const endDeg = getTagFloat(t, 51, 360);
      if (r < 1e-4) return [];
      const pts = sampleArcPoints(cx, cy, r, startDeg, endDeg);
      return [
        {
          type: 'arc',
          layer,
          color,
          cx,
          cy,
          r,
          startAngleDeg: startDeg,
          endAngleDeg: endDeg,
          points: pts,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'ELLIPSE') {
      const cx = getTagFloat(t, 10);
      const cy = getTagFloat(t, 20);
      const mx = getTagFloat(t, 11);
      const my = getTagFloat(t, 21);
      const ratio = getTagFloat(t, 40, 1);
      const startP = getTagFloat(t, 41, 0);
      const endP = getTagFloat(t, 42, Math.PI * 2);
      const majorLen = Math.hypot(mx, my);
      if (majorLen < 1e-4) return [];
      const minorX = (-my / majorLen) * (majorLen * ratio);
      const minorY = (mx / majorLen) * (majorLen * ratio);
      const pts: Point2D[] = [];
      const steps = 28;
      for (let s = 0; s <= steps; s++) {
        const param = startP + ((endP - startP) * s) / steps;
        pts.push({
          x: cx + mx * Math.cos(param) + minorX * Math.sin(param),
          y: cy + my * Math.cos(param) + minorY * Math.sin(param),
        });
      }
      return [
        {
          type: 'polyline',
          layer,
          color,
          points: pts,
          closed: Math.abs(endP - startP - Math.PI * 2) < 1e-2,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'SPLINE') {
      const pts: Point2D[] = [];
      const fitPts: Point2D[] = [];
      const ctrlPts: Point2D[] = [];
      let fx: number | null = null;
      let cx: number | null = null;
      for (const tag of t) {
        if (tag.code === 11) fx = Number.parseFloat(tag.value);
        else if (tag.code === 21 && fx !== null) {
          fitPts.push({ x: fx, y: Number.parseFloat(tag.value) });
          fx = null;
        } else if (tag.code === 10) cx = Number.parseFloat(tag.value);
        else if (tag.code === 20 && cx !== null) {
          ctrlPts.push({ x: cx, y: Number.parseFloat(tag.value) });
          cx = null;
        }
      }
      pts.push(...(fitPts.length >= 2 ? fitPts : ctrlPts));
      if (pts.length < 2) return [];
      return [
        {
          type: 'polyline',
          layer,
          color,
          points: pts,
          closed: (getTagInt(t, 70, 0) & 1) === 1,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'TEXT' || eType === 'MTEXT') {
      const chunks: string[] = [];
      for (const tag of t) {
        if (tag.code === 3 || tag.code === 1) {
          chunks.push(tag.value);
        }
      }
      const txt = cleanDxfText(chunks.join(''));
      if (!txt) return [];

      let x = getTagFloat(t, 10);
      let y = getTagFloat(t, 20);
      const height = Math.max(1.5, getTagFloat(t, 40, 3.5));

      let anchor: TextAnchor = 'start';
      let vAlign: TextVAlign = 'baseline';
      let rot = getTagFloat(t, 50, 0);

      if (eType === 'TEXT') {
        const hAlign = getTagInt(t, 72, 0);
        const vAlignCode = getTagInt(t, 73, 0);
        if (hAlign === 1 || hAlign === 4) anchor = 'middle';
        else if (hAlign === 2) anchor = 'end';

        if (vAlignCode === 2) vAlign = 'middle';
        else if (vAlignCode === 3) vAlign = 'top';

        // In DXF TEXT, when group 72 or 73 is non-zero, (11, 21) is the actual alignment point
        if (hAlign !== 0 || vAlignCode !== 0) {
          const ax = getTagValue(t, 11);
          const ay = getTagValue(t, 21);
          if (ax !== undefined && ay !== undefined) {
            x = Number.parseFloat(ax);
            y = Number.parseFloat(ay);
          }
        }
      } else {
        // MTEXT: group 71 attachment point (1..9) and group 11,21 direction vector
        const attach = getTagInt(t, 71, 1);
        const col = ((attach - 1) % 3); // 0=left, 1=center, 2=right
        const row = Math.floor((attach - 1) / 3); // 0=top, 1=middle, 2=bottom
        if (col === 1) anchor = 'middle';
        else if (col === 2) anchor = 'end';

        if (row === 0) vAlign = 'top';
        else if (row === 1) vAlign = 'middle';
        else vAlign = 'baseline';

        const dx = getTagFloat(t, 11, 0);
        const dy = getTagFloat(t, 21, 0);
        if (Math.hypot(dx, dy) > 1e-6) {
          rot = (Math.atan2(dy, dx) * 180) / Math.PI;
        }
      }

      const bbox = computeRotatedTextBBox(x, y, height, txt, rot, anchor, vAlign, 0);
      const renderBBox = computeRotatedTextBBox(
        x,
        y,
        height,
        txt,
        rot,
        anchor,
        vAlign,
        Math.max(1.2, height * 0.45),
      );

      return [
        {
          type: 'text',
          layer,
          color,
          x,
          y,
          height,
          rotationDeg: rot,
          anchor,
          vAlign,
          text: txt,
          bbox,
          renderBBox,
        },
      ];
    }

    if (eType === 'SOLID' || eType === '3DFACE') {
      const pts: Point2D[] = [];
      const pairs: Array<[number, number]> = [
        [10, 20],
        [11, 21],
        [12, 22],
        [13, 23],
      ];
      for (const [xc, yc] of pairs) {
        const xv = getTagValue(t, xc);
        const yv = getTagValue(t, yc);
        if (xv !== undefined && yv !== undefined) {
          pts.push({ x: Number.parseFloat(xv), y: Number.parseFloat(yv) });
        }
      }
      if (pts.length < 3) return [];
      return [
        {
          type: 'polyline',
          layer,
          color,
          points: pts,
          closed: true,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'DIMENSION') {
      const dimBlockName = getTagValue(t, 2);
      if (dimBlockName && blocksMap.has(dimBlockName)) {
        const blk = blocksMap.get(dimBlockName)!;
        const out: Primitive[] = [];
        for (const sub of blk.entities) {
          out.push(...convertEntity(sub, depth + 1));
        }
        if (out.length > 0) return out;
      }
      const p10 = { x: getTagFloat(t, 10), y: getTagFloat(t, 20) };
      const p13 = { x: getTagFloat(t, 13, p10.x), y: getTagFloat(t, 23, p10.y) };
      const p14 = { x: getTagFloat(t, 14, p10.x), y: getTagFloat(t, 24, p10.y) };
      const pts = [p13, p10, p14];
      return [
        {
          type: 'polyline',
          layer,
          color: '#475569',
          points: pts,
          closed: false,
          bbox: computePointsBBox(pts),
        },
      ];
    }

    if (eType === 'INSERT') {
      const blockName = getTagValue(t, 2);
      if (!blockName || !blocksMap.has(blockName)) return [];
      const blk = blocksMap.get(blockName)!;
      const ix = getTagFloat(t, 10, 0);
      const iy = getTagFloat(t, 20, 0);
      const sx = getTagFloat(t, 41, 1);
      const sy = getTagFloat(t, 42, 1);
      const rot = getTagFloat(t, 50, 0);

      const out: Primitive[] = [];
      for (const sub of blk.entities) {
        const subPrims = convertEntity(sub, depth + 1);
        for (const sp of subPrims) {
          out.push(
            transformPrimitive(
              sp,
              ix - blk.basePoint.x * sx,
              iy - blk.basePoint.y * sy,
              sx,
              sy,
              rot,
            ),
          );
        }
      }
      return out;
    }

    return [];
  }

  const allPrimitives: Primitive[] = [];
  for (const ent of modelEntities) {
    allPrimitives.push(...convertEntity(ent));
  }

  if (allPrimitives.length === 0) {
    throw new Error(
      `В пространстве модели DXF не найдено поддерживаемых примитивов (всего сущностей: ${modelEntities.length}).`,
    );
  }

  let filteredFrames = 0;
  const rawFrameBoxes: BBox[] = [];
  const usablePrimitives: Primitive[] = [];
  for (const prim of allPrimitives) {
    const w = prim.bbox.maxX - prim.bbox.minX;
    const h = prim.bbox.maxY - prim.bbox.minY;
    if (w > MAX_FRAME_WIDTH_MM && h > MAX_FRAME_HEIGHT_MM) {
      filteredFrames += 1;
      rawFrameBoxes.push(prim.bbox);
      continue;
    }
    usablePrimitives.push(prim);
  }

  if (usablePrimitives.length === 0) {
    throw new Error(
      'После фильтрации внешних рамок листа (> 400×280 мм) не осталось примитивов для нарезки.',
    );
  }

  // Phase A: Cluster non-text geometry first so footnotes/labels never bridge separate tables
  const geomPrimitives = usablePrimitives.filter((p) => p.type !== 'text');
  const textPrimitives = usablePrimitives.filter(
    (p): p is Extract<Primitive, { type: 'text' }> => p.type === 'text',
  );

  const clusterGroups: Array<{ prims: Primitive[]; geomBBox: BBox }> = [];

  if (geomPrimitives.length > 0) {
    const gn = geomPrimitives.length;
    const parent = new Int32Array(gn);
    for (let idx = 0; idx < gn; idx++) parent[idx] = idx;

    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };

    const union = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const order = Array.from({ length: gn }, (_, k) => k).sort(
      (a, b) => geomPrimitives[a].bbox.minX - geomPrimitives[b].bbox.minX,
    );

    for (let iIdx = 0; iIdx < gn; iIdx++) {
      const aIdx = order[iIdx];
      const aBox = geomPrimitives[aIdx].bbox;
      const aMaxXGap = aBox.maxX + MERGE_GAP_MM;

      for (let jIdx = iIdx + 1; jIdx < gn; jIdx++) {
        const bIdx = order[jIdx];
        const bBox = geomPrimitives[bIdx].bbox;
        if (bBox.minX > aMaxXGap) break;

        if (
          bBox.maxY + MERGE_GAP_MM >= aBox.minY &&
          bBox.minY - MERGE_GAP_MM <= aBox.maxY
        ) {
          union(aIdx, bIdx);
        }
      }
    }

    const grouped = new Map<number, Primitive[]>();
    for (let idx = 0; idx < gn; idx++) {
      const root = find(idx);
      let arr = grouped.get(root);
      if (!arr) {
        arr = [];
        grouped.set(root, arr);
      }
      arr.push(geomPrimitives[idx]);
    }

    for (const prims of grouped.values()) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of prims) {
        if (p.bbox.minX < minX) minX = p.bbox.minX;
        if (p.bbox.minY < minY) minY = p.bbox.minY;
        if (p.bbox.maxX > maxX) maxX = p.bbox.maxX;
        if (p.bbox.maxY > maxY) maxY = p.bbox.maxY;
      }
      clusterGroups.push({ prims, geomBBox: { minX, minY, maxX, maxY } });
    }
  }

  // Phase B: Attach each text label to its containing or single nearest geometry cluster
  const bboxDistance = (a: BBox, b: BBox): number => {
    const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
    const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
    return Math.hypot(dx, dy);
  };

  const orphanTexts: Array<Extract<Primitive, { type: 'text' }>> = [];

  for (const tp of textPrimitives) {
    const cx = (tp.bbox.minX + tp.bbox.maxX) / 2;
    const cy = (tp.bbox.minY + tp.bbox.maxY) / 2;

    let bestContainingIdx = -1;
    let bestContainingArea = Infinity;
    for (let cIdx = 0; cIdx < clusterGroups.length; cIdx++) {
      const gb = clusterGroups[cIdx].geomBBox;
      if (
        cx >= gb.minX - 0.5 &&
        cx <= gb.maxX + 0.5 &&
        cy >= gb.minY - 0.5 &&
        cy <= gb.maxY + 0.5
      ) {
        const area = (gb.maxX - gb.minX) * (gb.maxY - gb.minY);
        if (area < bestContainingArea) {
          bestContainingArea = area;
          bestContainingIdx = cIdx;
        }
      }
    }

    if (bestContainingIdx >= 0) {
      clusterGroups[bestContainingIdx].prims.push(tp);
      continue;
    }

    let nearestIdx = -1;
    let nearestDist = Infinity;
    for (let cIdx = 0; cIdx < clusterGroups.length; cIdx++) {
      const d = bboxDistance(tp.bbox, clusterGroups[cIdx].geomBBox);
      if (d < nearestDist) {
        nearestDist = d;
        nearestIdx = cIdx;
      }
    }

    if (nearestIdx >= 0 && nearestDist <= 10.0) {
      clusterGroups[nearestIdx].prims.push(tp);
    } else {
      orphanTexts.push(tp);
    }
  }

  // Cluster any standalone text blocks far from geometry
  if (orphanTexts.length > 0) {
    const tn = orphanTexts.length;
    const tParent = new Int32Array(tn);
    for (let idx = 0; idx < tn; idx++) tParent[idx] = idx;
    const tFind = (x: number): number => {
      while (tParent[x] !== x) {
        tParent[x] = tParent[tParent[x]];
        x = tParent[x];
      }
      return x;
    };
    for (let iIdx = 0; iIdx < tn; iIdx++) {
      for (let jIdx = iIdx + 1; jIdx < tn; jIdx++) {
        if (bboxDistance(orphanTexts[iIdx].bbox, orphanTexts[jIdx].bbox) <= MERGE_GAP_MM) {
          const ra = tFind(iIdx);
          const rb = tFind(jIdx);
          if (ra !== rb) tParent[rb] = ra;
        }
      }
    }
    const tGroups = new Map<number, Primitive[]>();
    for (let idx = 0; idx < tn; idx++) {
      const root = tFind(idx);
      const arr = tGroups.get(root) || [];
      arr.push(orphanTexts[idx]);
      tGroups.set(root, arr);
    }
    for (const prims of tGroups.values()) {
      clusterGroups.push({
        prims,
        geomBBox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      });
    }
  }

  // Phase C: Compute full renderBBox for each final cluster and filter noise/frames
  let filteredNoise = 0;
  const rawClusters: Array<{ prims: Primitive[]; bbox: BBox }> = [];

  for (const grp of clusterGroups) {
    const prims = grp.prims;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of prims) {
      const rb = p.type === 'text' ? p.renderBBox : p.bbox;
      if (rb.minX < minX) minX = rb.minX;
      if (rb.minY < minY) minY = rb.minY;
      if (rb.maxX > maxX) maxX = rb.maxX;
      if (rb.maxY > maxY) maxY = rb.maxY;
    }
    const w = maxX - minX;
    const h = maxY - minY;

    if (w < MIN_CLUSTER_WIDTH_MM && h < MIN_CLUSTER_HEIGHT_MM) {
      filteredNoise += 1;
      continue;
    }
    if (w > MAX_FRAME_WIDTH_MM && h > MAX_FRAME_HEIGHT_MM && prims.length <= 10) {
      filteredFrames += 1;
      rawFrameBoxes.push({ minX, minY, maxX, maxY });
      continue;
    }
    rawClusters.push({ prims, bbox: { minX, minY, maxX, maxY } });
  }

  if (rawClusters.length === 0) {
    warnings.push(
      'Не найдено кластеров больше 15×15 мм. Проверьте масштаб единиц в DXF (должны быть миллиметры).',
    );
  }

  // Merge concentric/double-border outer frames into ordered DXF pages
  const pageFrames: BBox[] = rawFrameBoxes.map((b) => ({ ...b }));
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < pageFrames.length; i++) {
      for (let j = i + 1; j < pageFrames.length; j++) {
        const a = pageFrames[i];
        const b = pageFrames[j];
        const ix1 = Math.max(a.minX, b.minX);
        const iy1 = Math.max(a.minY, b.minY);
        const ix2 = Math.min(a.maxX, b.maxX);
        const iy2 = Math.min(a.maxY, b.maxY);
        if (ix2 > ix1 && iy2 > iy1) {
          const interArea = (ix2 - ix1) * (iy2 - iy1);
          const areaA = Math.max(1, (a.maxX - a.minX) * (a.maxY - a.minY));
          const areaB = Math.max(1, (b.maxX - b.minX) * (b.maxY - b.minY));
          if (interArea >= 0.55 * Math.min(areaA, areaB)) {
            pageFrames[i] = {
              minX: Math.min(a.minX, b.minX),
              minY: Math.min(a.minY, b.minY),
              maxX: Math.max(a.maxX, b.maxX),
              maxY: Math.max(a.maxY, b.maxY),
            };
            pageFrames.splice(j, 1);
            mergedAny = true;
            break;
          }
        }
      }
      if (mergedAny) break;
    }
  }

  pageFrames.sort((a, b) => {
    const cyA = (a.minY + a.maxY) / 2;
    const cyB = (b.minY + b.maxY) / 2;
    const rowDiff = Math.round((cyB - cyA) / 140);
    if (rowDiff !== 0) return rowDiff;
    return a.minX - b.minX;
  });

  const assignPageForCluster = (box: BBox): { pageIndex: number; pageTitle: string } => {
    if (pageFrames.length === 0) {
      return { pageIndex: 1, pageTitle: 'Страница 1' };
    }
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;

    let bestIdx = -1;
    let bestArea = Infinity;
    for (let fIdx = 0; fIdx < pageFrames.length; fIdx++) {
      const f = pageFrames[fIdx];
      if (
        cx >= f.minX - 15 &&
        cx <= f.maxX + 15 &&
        cy >= f.minY - 15 &&
        cy <= f.maxY + 15
      ) {
        const area = (f.maxX - f.minX) * (f.maxY - f.minY);
        if (area < bestArea) {
          bestArea = area;
          bestIdx = fIdx;
        }
      }
    }

    if (bestIdx < 0) {
      let nearestIdx = -1;
      let nearestDist = Infinity;
      for (let fIdx = 0; fIdx < pageFrames.length; fIdx++) {
        const d = bboxDistance(box, pageFrames[fIdx]);
        if (d < nearestDist) {
          nearestDist = d;
          nearestIdx = fIdx;
        }
      }
      if (nearestIdx >= 0 && nearestDist <= 45) {
        bestIdx = nearestIdx;
      }
    }

    if (bestIdx >= 0) {
      return { pageIndex: bestIdx + 1, pageTitle: `Страница ${bestIdx + 1}` };
    }
    return { pageIndex: pageFrames.length + 1, pageTitle: 'Вне рамок' };
  };

  const taggedClusters = rawClusters.map((c) => ({
    ...c,
    ...assignPageForCluster(c.bbox),
  }));

  taggedClusters.sort((a, b) => {
    if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
    const rowDiff = Math.round((b.bbox.maxY - a.bbox.maxY) / 40);
    if (rowDiff !== 0) return rowDiff;
    return a.bbox.minX - b.bbox.minX;
  });

  const parsedBlocks: ParsedBlock[] = [];
  let tablesCount = 0;
  let sketchesCount = 0;

  taggedClusters.forEach((cluster, index) => {
    const { prims, bbox, pageIndex, pageTitle } = cluster;
    const rawW = Math.max(1, bbox.maxX - bbox.minX);
    const rawH = Math.max(1, bbox.maxY - bbox.minY);

    let hvSegments = 0;
    let totalSegments = 0;
    let curvedPrimitives = 0;
    let textCount = 0;
    let wordTextCount = 0;
    const layerSet = new Set<string>();
    const numericTitles: string[] = [];
    const wordTitles: string[] = [];

    const checkSegment = (seg: Segment) => {
      const dx = Math.abs(seg.x2 - seg.x1);
      const dy = Math.abs(seg.y2 - seg.y1);
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) return;
      totalSegments += 1;
      if (dy <= 0.05 || dx <= 0.05 || Math.min(dx, dy) / Math.max(dx, dy) < 0.01) {
        hvSegments += 1;
      }
    };

    for (const p of prims) {
      layerSet.add(p.layer);
      if (p.type === 'line') {
        checkSegment({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2 });
      } else if (p.type === 'polyline') {
        for (let k = 0; k + 1 < p.points.length; k++) {
          checkSegment({
            x1: p.points[k].x,
            y1: p.points[k].y,
            x2: p.points[k + 1].x,
            y2: p.points[k + 1].y,
          });
        }
        if (p.closed && p.points.length > 2) {
          checkSegment({
            x1: p.points[p.points.length - 1].x,
            y1: p.points[p.points.length - 1].y,
            x2: p.points[0].x,
            y2: p.points[0].y,
          });
        }
      } else if (p.type === 'circle' || p.type === 'arc') {
        curvedPrimitives += 1;
      } else if (p.type === 'text') {
        textCount += 1;
        const cleanFirstLine = p.text.split('\n')[0].trim();
        const hasLetters = /[A-Za-zА-Яа-яЁё]{2,}/.test(cleanFirstLine);
        if (hasLetters) {
          wordTextCount += 1;
          if (cleanFirstLine.length >= 2 && cleanFirstLine.length <= 42) {
            wordTitles.push(cleanFirstLine);
          }
        } else if (cleanFirstLine.length >= 1 && cleanFirstLine.length <= 42) {
          numericTitles.push(cleanFirstLine);
        }
      }
    }

    const nonTextCount = prims.length - textCount;
    const denom = totalSegments + curvedPrimitives * 2;
    const hvRatio = denom > 0 ? hvSegments / denom : 0;

    // A real BOM/specification table has an orthogonal grid (>= 6 H/V lines),
    // >= 4 text cells (>= 2 with words, not just dimension numbers),
    // high text-to-geometry density, and no CAD circles/arcs.
    const hasTabularText =
      textCount >= 4 &&
      wordTextCount >= 2 &&
      textCount >= nonTextCount * 0.08;

    const isOrthogonalGrid =
      totalSegments >= 6 &&
      hvRatio > 0.90 &&
      (curvedPrimitives === 0 ||
        (curvedPrimitives <= 1 && textCount >= 10 && wordTextCount >= 4 && textCount >= nonTextCount * 0.2));

    const kind: BlockKind = hasTabularText && isOrthogonalGrid ? 'Таблица' : 'Эскиз';

    if (kind === 'Таблица') tablesCount += 1;
    else sketchesCount += 1;

    const { svg, vbWidthMm, vbHeightMm } = renderClusterToSvg(prims, bbox, rawW, rawH);
    const defaultName =
      kind === 'Таблица' ? `Таблица #${tablesCount}` : `Эскиз #${sketchesCount}`;
    const bestTitle = wordTitles[0] || numericTitles[0];
    const guessedName = bestTitle ? `${kind}: ${bestTitle}` : defaultName;

    parsedBlocks.push({
      id: `blk_${index + 1}_${Math.random().toString(36).slice(2, 7)}`,
      name: guessedName,
      kind,
      widthMm: vbWidthMm,
      heightMm: vbHeightMm,
      primitiveCount: prims.length,
      hvRatio: Number(hvRatio.toFixed(3)),
      layers: Array.from(layerSet),
      svg,
      pageIndex,
      pageTitle,
    });
  });

  return {
    blocks: parsedBlocks,
    stats: {
      filename,
      detectedEncoding,
      totalEntities: allPrimitives.length,
      filteredFrames,
      filteredNoise,
      clustersCount: parsedBlocks.length,
      tablesCount,
      sketchesCount,
      sanitizedLayers,
      warnings,
    },
  };
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderClusterToSvg(
  prims: Primitive[],
  bbox: BBox,
  rawW: number,
  rawH: number,
): { svg: string; vbWidthMm: number; vbHeightMm: number } {
  const maxTextH = prims.reduce(
    (acc, p) => (p.type === 'text' ? Math.max(acc, p.height) : acc),
    3.5,
  );
  const pad = Number(Math.max(3.5, maxTextH * 0.85).toFixed(2));
  const vbWidthMm = Number((rawW + pad * 2).toFixed(2));
  const vbHeightMm = Number((rawH + pad * 2).toFixed(2));
  const strokeWidth = Math.max(0.22, Math.min(0.45, Math.max(rawW, rawH) * 0.0022));

  const mapX = (x: number) => Number((x - bbox.minX + pad).toFixed(3));
  const mapY = (y: number) => Number((bbox.maxY - y + pad).toFixed(3));

  const elements: string[] = [];

  for (const p of prims) {
    const layerAttr = ` data-layer="${escapeXml(p.layer)}"`;
    if (p.type === 'line') {
      elements.push(
        `<line x1="${mapX(p.x1)}" y1="${mapY(p.y1)}" x2="${mapX(p.x2)}" y2="${mapY(p.y2)}" stroke="${p.color}" stroke-width="${strokeWidth}" stroke-linecap="round"${layerAttr} />`,
      );
    } else if (p.type === 'polyline') {
      if (p.points.length < 2) continue;
      const d =
        p.points
          .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(pt.x)},${mapY(pt.y)}`)
          .join(' ') + (p.closed ? ' Z' : '');
      elements.push(
        `<path d="${d}" fill="none" stroke="${p.color}" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round"${layerAttr} />`,
      );
    } else if (p.type === 'circle') {
      elements.push(
        `<circle cx="${mapX(p.cx)}" cy="${mapY(p.cy)}" r="${p.r.toFixed(3)}" fill="none" stroke="${p.color}" stroke-width="${strokeWidth}"${layerAttr} />`,
      );
    } else if (p.type === 'arc') {
      if (p.points.length < 2) continue;
      const d = p.points
        .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(pt.x)},${mapY(pt.y)}`)
        .join(' ');
      elements.push(
        `<path d="${d}" fill="none" stroke="${p.color}" stroke-width="${strokeWidth}" stroke-linecap="round"${layerAttr} />`,
      );
    } else if (p.type === 'text') {
      const tx = mapX(p.x);
      const ty = mapY(p.y);
      const fontSize = Math.max(2.2, p.height).toFixed(2);
      const lines = p.text.split('\n');
      const rotAttr =
        Math.abs(p.rotationDeg) > 0.1
          ? ` transform="rotate(${(-p.rotationDeg).toFixed(2)} ${tx} ${ty})"`
          : '';
      const anchorAttr = p.anchor !== 'start' ? ` text-anchor="${p.anchor}"` : '';
      const dyBase = p.vAlign === 'middle' ? '0.35em' : p.vAlign === 'top' ? '0.85em' : '';
      const dyAttr = dyBase ? ` dy="${dyBase}"` : '';

      lines.forEach((line, lineIdx) => {
        const ly = Number((ty + lineIdx * p.height * 1.2).toFixed(3));
        elements.push(
          `<text x="${tx}" y="${ly}" font-family="DejaVu Sans, sans-serif" font-size="${fontSize}" fill="${p.color}"${anchorAttr}${dyAttr}${rotAttr}${layerAttr}>${escapeXml(line)}</text>`,
        );
      });
    }
  }

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbWidthMm} ${vbHeightMm}" width="${vbWidthMm}mm" height="${vbHeightMm}mm">${elements.join('')}</svg>`,
    vbWidthMm,
    vbHeightMm,
  };
}
