export interface SvgElemItem {
  uid: string;
  tag: string;
  layer: string;
  color: string;
  isMask: boolean;
  attrs: Record<string, string>;
  textContent: string;
}

export interface TableGridCell {
  key: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  textUids: string[];
  value: string;
  isHeaderLike: boolean;
}

export interface ExtractedTableGrid {
  id: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  rowYs: number[];
  colXs: number[];
  rowsCount: number;
  colsCount: number;
  cellsByRow: TableGridCell[][];
  deletableRows: boolean[];
  templateFontSize: number;
  templateFontFamily: string;
  templateColor: string;
  templateItalic: boolean;
  templateStroke: string;
  templateStrokeWidth: string;
  templateLayer: string;
}

export interface ExtractedTablesResult {
  tables: ExtractedTableGrid[];
  outsideTextUids: string[];
}

interface RawSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: string;
  layer: string;
  uid: string;
}

function parsePathSegments(item: SvgElemItem): RawSegment[] {
  const d = item.attrs.d || '';
  const tokens = d.match(/[MLZmlz]|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const segs: RawSegment[] = [];
  const stroke = item.attrs.stroke || '#111827';
  const strokeWidth = item.attrs['stroke-width'] || '0.28';
  const layer = item.layer || '0';

  let idx = 0;
  let cmd = 'M';
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  while (idx < tokens.length) {
    const tk = tokens[idx];
    if (/^[MLZmlz]$/.test(tk)) {
      cmd = tk;
      idx += 1;
      if (cmd === 'Z' || cmd === 'z') {
        if (Math.hypot(startX - curX, startY - curY) > 1e-4) {
          segs.push({
            x1: curX,
            y1: curY,
            x2: startX,
            y2: startY,
            stroke,
            strokeWidth,
            layer,
            uid: item.uid,
          });
        }
        curX = startX;
        curY = startY;
      }
      continue;
    }

    const x = Number.parseFloat(tokens[idx]);
    const y = Number.parseFloat(tokens[idx + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) break;
    idx += 2;

    if (cmd === 'M') {
      curX = x;
      curY = y;
      startX = x;
      startY = y;
      cmd = 'L';
    } else if (cmd === 'm') {
      curX += x;
      curY += y;
      startX = curX;
      startY = curY;
      cmd = 'l';
    } else if (cmd === 'L') {
      segs.push({ x1: curX, y1: curY, x2: x, y2: y, stroke, strokeWidth, layer, uid: item.uid });
      curX = x;
      curY = y;
    } else if (cmd === 'l') {
      const nx = curX + x;
      const ny = curY + y;
      segs.push({ x1: curX, y1: curY, x2: nx, y2: ny, stroke, strokeWidth, layer, uid: item.uid });
      curX = nx;
      curY = ny;
    }
  }

  return segs;
}

function collectGridSegments(items: SvgElemItem[]): RawSegment[] {
  const segs: RawSegment[] = [];
  for (const item of items) {
    if (item.isMask) continue;
    if (item.tag === 'line') {
      const x1 = Number.parseFloat(item.attrs.x1 || '');
      const y1 = Number.parseFloat(item.attrs.y1 || '');
      const x2 = Number.parseFloat(item.attrs.x2 || '');
      const y2 = Number.parseFloat(item.attrs.y2 || '');
      if ([x1, y1, x2, y2].every(Number.isFinite)) {
        segs.push({
          x1,
          y1,
          x2,
          y2,
          stroke: item.attrs.stroke || '#111827',
          strokeWidth: item.attrs['stroke-width'] || '0.28',
          layer: item.layer || '0',
          uid: item.uid,
        });
      }
    } else if (item.tag === 'path') {
      segs.push(...parsePathSegments(item));
    } else if (item.tag === 'rect') {
      const x = Number.parseFloat(item.attrs.x || '');
      const y = Number.parseFloat(item.attrs.y || '');
      const w = Number.parseFloat(item.attrs.width || '');
      const h = Number.parseFloat(item.attrs.height || '');
      if ([x, y, w, h].every(Number.isFinite) && w > 0.5 && h > 0.5) {
        const stroke = item.attrs.stroke || '#111827';
        const strokeWidth = item.attrs['stroke-width'] || '0.28';
        const layer = item.layer || '0';
        segs.push(
          { x1: x, y1: y, x2: x + w, y2: y, stroke, strokeWidth, layer, uid: item.uid },
          { x1: x + w, y1: y, x2: x + w, y2: y + h, stroke, strokeWidth, layer, uid: item.uid },
          { x1: x + w, y1: y + h, x2: x, y2: y + h, stroke, strokeWidth, layer, uid: item.uid },
          { x1: x, y1: y + h, x2: x, y2: y, stroke, strokeWidth, layer, uid: item.uid },
        );
      }
    }
  }
  return segs;
}

function clusterValues(vals: number[], tol = 0.8): number[] {
  if (vals.length === 0) return [];
  const sorted = [...vals].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const lastCluster = clusters[clusters.length - 1];
    const avg = lastCluster.reduce((a, b) => a + b, 0) / lastCluster.length;
    if (cur - avg <= tol) {
      lastCluster.push(cur);
    } else {
      clusters.push([cur]);
    }
  }
  return clusters.map((c) => Number((c.reduce((a, b) => a + b, 0) / c.length).toFixed(3)));
}

function computeTextVisualCenter(item: SvgElemItem): { x: number; y: number; fontSize: number } {
  const x = Number.parseFloat(item.attrs.x || '0') || 0;
  const y = Number.parseFloat(item.attrs.y || '0') || 0;
  const fontSize = Number.parseFloat(item.attrs['font-size'] || '3.5') || 3.5;
  const dy = item.attrs.dy || '';

  let visualY = y - fontSize * 0.35;
  if (dy.includes('0.85')) {
    visualY = y + fontSize * 0.45;
  } else if (dy.includes('0.35')) {
    visualY = y;
  }
  return { x, y: visualY, fontSize };
}

export function extractTablesFromSvgItems(items: SvgElemItem[]): ExtractedTablesResult {
  const allSegs = collectGridSegments(items);
  const hvSegs = allSegs.filter((s) => {
    const dx = Math.abs(s.x2 - s.x1);
    const dy = Math.abs(s.y2 - s.y1);
    const isH = dy <= 0.4 && dx >= 4;
    const isV = dx <= 0.4 && dy >= 2.2;
    return isH || isV;
  });

  if (hvSegs.length < 5) {
    return {
      tables: [],
      outsideTextUids: items.filter((i) => i.tag === 'text').map((i) => i.uid),
    };
  }

  // Group connected HV segments into candidate table grids
  const boxes = hvSegs.map((s) => ({
    minX: Math.min(s.x1, s.x2) - 1.6,
    minY: Math.min(s.y1, s.y2) - 1.6,
    maxX: Math.max(s.x1, s.x2) + 1.6,
    maxY: Math.max(s.y1, s.y2) + 1.6,
  }));

  const visitedSeg = new Array(hvSegs.length).fill(false);
  const components: RawSegment[][] = [];

  for (let i = 0; i < hvSegs.length; i++) {
    if (visitedSeg[i]) continue;
    visitedSeg[i] = true;
    const queue = [i];
    const comp: RawSegment[] = [];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      comp.push(hvSegs[cur]);
      const a = boxes[cur];
      for (let j = 0; j < hvSegs.length; j++) {
        if (visitedSeg[j]) continue;
        const b = boxes[j];
        if (a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY) {
          visitedSeg[j] = true;
          queue.push(j);
        }
      }
    }
    components.push(comp);
  }

  const textItems = items.filter((i) => i.tag === 'text');
  const assignedTextUids = new Set<string>();
  const tables: ExtractedTableGrid[] = [];

  const candidateComps = components
    .map((comp) => {
      const hSegs = comp
        .filter((s) => Math.abs(s.y2 - s.y1) <= 0.4 && Math.abs(s.x2 - s.x1) >= 4)
        .map((s) => ({
          y: (s.y1 + s.y2) / 2,
          x1: Math.min(s.x1, s.x2),
          x2: Math.max(s.x1, s.x2),
          stroke: s.stroke,
          strokeWidth: s.strokeWidth,
          layer: s.layer,
        }));
      const vSegs = comp
        .filter((s) => Math.abs(s.x2 - s.x1) <= 0.4 && Math.abs(s.y2 - s.y1) >= 2.2)
        .map((s) => ({
          x: (s.x1 + s.x2) / 2,
          y1: Math.min(s.y1, s.y2),
          y2: Math.max(s.y1, s.y2),
          stroke: s.stroke,
          strokeWidth: s.strokeWidth,
          layer: s.layer,
        }));

      const rowYs = clusterValues(hSegs.map((s) => s.y), 0.8);
      const colXs = clusterValues(vSegs.map((s) => s.x), 0.8);
      return { comp, hSegs, vSegs, rowYs, colXs };
    })
    .filter((c) => c.rowYs.length >= 3 && c.colXs.length >= 3)
    .sort((a, b) => a.rowYs[0] - b.rowYs[0]);

  candidateComps.forEach((cand, idx) => {
    const { hSegs, vSegs, rowYs, colXs } = cand;
    const rowsCount = rowYs.length - 1;
    const colsCount = colXs.length - 1;
    const minX = colXs[0];
    const maxX = colXs[colsCount];
    const minY = rowYs[0];
    const maxY = rowYs[rowsCount];

    const hasVerticalWall = (colX: number, yTop: number, yBot: number): boolean => {
      const span = Math.max(0.5, yBot - yTop);
      let covered = 0;
      for (const vs of vSegs) {
        if (Math.abs(vs.x - colX) > 0.9) continue;
        const overlap = Math.min(vs.y2, yBot) - Math.max(vs.y1, yTop);
        if (overlap > 0) covered += overlap;
      }
      return covered >= span * 0.55;
    };

    const hasHorizontalWall = (rowY: number, xLeft: number, xRight: number): boolean => {
      const span = Math.max(0.5, xRight - xLeft);
      let covered = 0;
      for (const hs of hSegs) {
        if (Math.abs(hs.y - rowY) > 0.9) continue;
        const overlap = Math.min(hs.x2, xRight) - Math.max(hs.x1, xLeft);
        if (overlap > 0) covered += overlap;
      }
      return covered >= span * 0.55;
    };

    const visited: boolean[][] = Array.from({ length: rowsCount }, () =>
      Array(colsCount).fill(false),
    );
    const cellsByRow: TableGridCell[][] = Array.from({ length: rowsCount }, () => []);
    const allGridCells: TableGridCell[] = [];

    for (let r = 0; r < rowsCount; r++) {
      for (let c = 0; c < colsCount; c++) {
        if (visited[r][c]) continue;

        let colSpan = 1;
        while (
          c + colSpan < colsCount &&
          !visited[r][c + colSpan] &&
          !hasVerticalWall(colXs[c + colSpan], rowYs[r], rowYs[r + 1])
        ) {
          colSpan += 1;
        }

        let rowSpan = 1;
        while (r + rowSpan < rowsCount) {
          let canExpandDown = true;
          for (let cc = c; cc < c + colSpan; cc++) {
            if (visited[r + rowSpan][cc]) {
              canExpandDown = false;
              break;
            }
            if (hasHorizontalWall(rowYs[r + rowSpan], colXs[cc], colXs[cc + 1])) {
              canExpandDown = false;
              break;
            }
          }
          if (canExpandDown) {
            for (let cc = c + 1; cc < c + colSpan; cc++) {
              if (hasVerticalWall(colXs[cc], rowYs[r + rowSpan], rowYs[r + rowSpan + 1])) {
                canExpandDown = false;
                break;
              }
            }
          }
          if (!canExpandDown) break;
          rowSpan += 1;
        }

        for (let rr = r; rr < r + rowSpan; rr++) {
          for (let cc = c; cc < c + colSpan; cc++) {
            visited[rr][cc] = true;
          }
        }

        const cell: TableGridCell = {
          key: `t${idx}_r${r}_c${c}`,
          row: r,
          col: c,
          rowSpan,
          colSpan,
          x1: colXs[c],
          y1: rowYs[r],
          x2: colXs[c + colSpan],
          y2: rowYs[r + rowSpan],
          textUids: [],
          value: '',
          isHeaderLike: r === 0 || (r === 1 && rowYs.length >= 4 && allGridCells.some((gc) => gc.row === 0 && gc.rowSpan > 1)),
        };

        cellsByRow[r].push(cell);
        allGridCells.push(cell);
      }
    }

    // Assign texts falling inside this table box to their matching cell
    const cellTextItems = new Map<string, SvgElemItem[]>();
    const tableTexts: SvgElemItem[] = [];

    for (const tItem of textItems) {
      if (assignedTextUids.has(tItem.uid)) continue;
      const center = computeTextVisualCenter(tItem);
      const anchor = tItem.attrs['text-anchor'] || 'start';
      // Nudge anchor x slightly inward when text is left/right aligned near a border
      const probeX =
        anchor === 'start'
          ? center.x + 0.8
          : anchor === 'end'
            ? center.x - 0.8
            : center.x;

      if (
        probeX < minX - 1.5 ||
        probeX > maxX + 1.5 ||
        center.y < minY - 1.5 ||
        center.y > maxY + 1.5
      ) {
        continue;
      }

      let matched = allGridCells.find(
        (cell) =>
          probeX >= cell.x1 - 0.8 &&
          probeX <= cell.x2 + 0.8 &&
          center.y >= cell.y1 - 0.8 &&
          center.y <= cell.y2 + 0.8,
      );

      if (!matched && allGridCells.length > 0) {
        // Nearest cell inside grid fallback
        let bestDist = Infinity;
        for (const cell of allGridCells) {
          const cx = (cell.x1 + cell.x2) / 2;
          const cy = (cell.y1 + cell.y2) / 2;
          const d = Math.hypot(probeX - cx, center.y - cy);
          if (d < bestDist) {
            bestDist = d;
            matched = cell;
          }
        }
      }

      if (matched) {
        assignedTextUids.add(tItem.uid);
        tableTexts.push(tItem);
        const list = cellTextItems.get(matched.key) || [];
        list.push(tItem);
        cellTextItems.set(matched.key, list);
      }
    }

    for (const cell of allGridCells) {
      const list = cellTextItems.get(cell.key);
      if (list && list.length > 0) {
        list.sort((a, b) => {
          const ya = Number.parseFloat(a.attrs.y || '0') || 0;
          const yb = Number.parseFloat(b.attrs.y || '0') || 0;
          if (Math.abs(ya - yb) > 0.6) return ya - yb;
          return (Number.parseFloat(a.attrs.x || '0') || 0) - (Number.parseFloat(b.attrs.x || '0') || 0);
        });
        cell.textUids = list.map((t) => t.uid);
        cell.value = list.map((t) => t.textContent).join('\n');
      }
    }

    const deletableRows = Array.from({ length: rowsCount }, (_v, r) => {
      if (rowsCount <= 1) return false;
      // Row is cleanly deletable if every cell starting or spanning into r has rowSpan === 1
      return !allGridCells.some(
        (cell) => cell.rowSpan > 1 && r >= cell.row && r < cell.row + cell.rowSpan,
      );
    });

    const sampleText = tableTexts[tableTexts.length - 1] || tableTexts[0] || textItems[0];
    const templateFontSize = sampleText
      ? Number.parseFloat(sampleText.attrs['font-size'] || '3.4') || 3.4
      : 3.4;
    const templateFontFamily = sampleText?.attrs['font-family'] || 'DejaVu Sans, sans-serif';
    const templateColor = sampleText?.attrs.fill || '#111827';
    const templateItalic = sampleText?.attrs['font-style'] === 'italic';

    const sampleLine = hSegs[0] || vSegs[0];
    tables.push({
      id: `tbl_${idx + 1}`,
      minX,
      minY,
      maxX,
      maxY,
      rowYs,
      colXs,
      rowsCount,
      colsCount,
      cellsByRow,
      deletableRows,
      templateFontSize,
      templateFontFamily,
      templateColor,
      templateItalic,
      templateStroke: sampleLine?.stroke || '#111827',
      templateStrokeWidth: sampleLine?.strokeWidth || '0.28',
      templateLayer: sampleLine?.layer || 'Основная',
    });
  });

  const outsideTextUids = textItems
    .filter((t) => !assignedTextUids.has(t.uid))
    .sort((a, b) => {
      const ya = Number.parseFloat(a.attrs.y || '0') || 0;
      const yb = Number.parseFloat(b.attrs.y || '0') || 0;
      if (Math.abs(ya - yb) > 1.5) return ya - yb;
      return (Number.parseFloat(a.attrs.x || '0') || 0) - (Number.parseFloat(b.attrs.x || '0') || 0);
    })
    .map((t) => t.uid);

  return { tables, outsideTextUids };
}

function shiftTransformPivot(transform: string | undefined, dy: number): string | undefined {
  if (!transform) return undefined;
  return transform.replace(
    /rotate\(\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\)/i,
    (_m, ang, rx, ry) => {
      const ny = (Number.parseFloat(ry) + dy).toFixed(3);
      return `rotate(${ang} ${rx} ${ny})`;
    },
  );
}

function shiftPathVertical(d: string, thresholdY: number, dy: number): string {
  const tokens = d.match(/[MLZmlz]|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g);
  if (!tokens) return d;

  const out: string[] = [];
  let idx = 0;
  let cmd = 'M';
  while (idx < tokens.length) {
    const tk = tokens[idx];
    if (/^[MLZmlz]$/.test(tk)) {
      cmd = tk;
      out.push(tk);
      idx += 1;
      continue;
    }
    const x = Number.parseFloat(tokens[idx]);
    const y = Number.parseFloat(tokens[idx + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) break;
    idx += 2;
    if (cmd === 'M' || cmd === 'L') {
      const ny = y >= thresholdY ? Number((y + dy).toFixed(3)) : y;
      out.push(`${x},${ny}`);
      if (cmd === 'M') cmd = 'L';
    } else {
      out.push(`${x},${y}`);
    }
  }
  return out.join(' ');
}

export function applyCellValueToSvgItems(
  items: SvgElemItem[],
  table: ExtractedTableGrid,
  cell: TableGridCell,
  rawValue: string,
  defaults?: { fontFamily?: string; fontItalic?: boolean },
): SvgElemItem[] {
  const lines = rawValue.split('\n');
  const existingUids = cell.textUids;

  if (existingUids.length === 0) {
    const trimmed = rawValue.trim();
    if (!trimmed) return items;

    const fs = table.templateFontSize;
    const cellW = Math.max(4, cell.x2 - cell.x1);
    const cellH = Math.max(4, cell.y2 - cell.y1);
    const xPos = Number((cell.x1 + Math.min(2.2, cellW * 0.15)).toFixed(3));
    const lineStep = fs * 1.2;
    const totalH = (lines.length - 1) * lineStep;
    const startY = cell.y1 + cellH / 2 - totalH / 2 + fs * 0.35;

    const created: SvgElemItem[] = lines.map((lineText, idx) => {
      const attrs: Record<string, string> = {
        x: String(xPos),
        y: (startY + idx * lineStep).toFixed(3),
        'font-family': defaults?.fontFamily || table.templateFontFamily,
        'font-size': fs.toFixed(2),
        'data-base-font-size': fs.toFixed(2),
        fill: table.templateColor,
        'data-layer': table.templateLayer,
      };
      if (defaults?.fontItalic || table.templateItalic) {
        attrs['font-style'] = 'italic';
      }
      return {
        uid: `tcell_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${idx}`,
        tag: 'text',
        layer: table.templateLayer,
        color: table.templateColor,
        isMask: false,
        attrs,
        textContent: lineText,
      };
    });

    return [...items, ...created];
  }

  // Update existing text element(s) in-place so formatting, anchor, and alignment stay intact
  const firstUid = existingUids[0];
  const extraUids = new Set(existingUids.slice(1));
  const templateItem = items.find((i) => i.uid === firstUid);
  if (!templateItem) return items;

  const fs = Number.parseFloat(templateItem.attrs['font-size'] || String(table.templateFontSize)) || table.templateFontSize;
  const baseY = Number.parseFloat(templateItem.attrs.y || '0') || 0;
  const lineStep = fs * 1.2;

  const nextItems: SvgElemItem[] = [];
  for (const it of items) {
    if (extraUids.has(it.uid)) continue;
    if (it.uid !== firstUid) {
      nextItems.push(it);
      continue;
    }

    nextItems.push({
      ...it,
      textContent: lines[0] ?? '',
    });

    for (let li = 1; li < lines.length; li++) {
      const nextY = (baseY + li * lineStep).toFixed(3);
      nextItems.push({
        ...it,
        uid: `tcell_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}_${li}`,
        attrs: { ...it.attrs, y: nextY },
        textContent: lines[li],
      });
    }
  }

  return nextItems;
}

export function appendRowToTableInSvg(
  items: SvgElemItem[],
  viewBox: [number, number, number, number],
  table: ExtractedTableGrid,
): { items: SvgElemItem[]; viewBox: [number, number, number, number] } {
  const rCount = table.rowsCount;
  const insertY = table.rowYs[rCount];
  const rowH = Number(
    Math.max(5.5, table.rowYs[rCount] - table.rowYs[rCount - 1]).toFixed(3),
  );
  const dy = rowH;
  const threshold = insertY - 0.8;

  let hasBottomHorizontalLine = false;
  const extraItems: SvgElemItem[] = [];

  const nextItems = items.map((item) => {
    if (item.tag === 'line') {
      const x1 = Number.parseFloat(item.attrs.x1 || '0');
      const y1 = Number.parseFloat(item.attrs.y1 || '0');
      const x2 = Number.parseFloat(item.attrs.x2 || '0');
      const y2 = Number.parseFloat(item.attrs.y2 || '0');
      const isH = Math.abs(y1 - y2) <= 0.4;

      if (isH) {
        const yAvg = (y1 + y2) / 2;
        const xMin = Math.min(x1, x2);
        const xMax = Math.max(x1, x2);
        if (yAvg > insertY + 0.8) {
          return {
            ...item,
            attrs: {
              ...item.attrs,
              y1: (y1 + dy).toFixed(3),
              y2: (y2 + dy).toFixed(3),
            },
          };
        }
        if (
          Math.abs(yAvg - insertY) <= 0.85 &&
          xMax > table.minX - 1 &&
          xMin < table.maxX + 1
        ) {
          hasBottomHorizontalLine = true;
          extraItems.push({
            ...item,
            uid: `trow_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            attrs: {
              ...item.attrs,
              y1: (y1 + dy).toFixed(3),
              y2: (y2 + dy).toFixed(3),
            },
          });
          return item;
        }
        return item;
      }

      // Vertical or sloped line
      const nextY1 = y1 >= threshold ? Number((y1 + dy).toFixed(3)) : y1;
      const nextY2 = y2 >= threshold ? Number((y2 + dy).toFixed(3)) : y2;
      if (nextY1 !== y1 || nextY2 !== y2) {
        return {
          ...item,
          attrs: { ...item.attrs, y1: String(nextY1), y2: String(nextY2) },
        };
      }
      return item;
    }

    if (item.tag === 'path' && item.attrs.d) {
      const shiftedD = shiftPathVertical(item.attrs.d, threshold, dy);
      if (shiftedD !== item.attrs.d) {
        return { ...item, attrs: { ...item.attrs, d: shiftedD } };
      }
      return item;
    }

    if (item.tag === 'rect') {
      const ry = Number.parseFloat(item.attrs.y || '0');
      const rh = Number.parseFloat(item.attrs.height || '0');
      if (ry > insertY + 0.8) {
        return { ...item, attrs: { ...item.attrs, y: (ry + dy).toFixed(3) } };
      }
      if (ry + rh >= threshold) {
        return { ...item, attrs: { ...item.attrs, height: (rh + dy).toFixed(3) } };
      }
      return item;
    }

    if (item.tag === 'text') {
      const ty = Number.parseFloat(item.attrs.y || '0');
      if (ty > insertY + 0.8) {
        const nextAttrs: Record<string, string> = { ...item.attrs, y: (ty + dy).toFixed(3) };
        const tr = shiftTransformPivot(item.attrs.transform, dy);
        if (tr) nextAttrs.transform = tr;
        return { ...item, attrs: nextAttrs };
      }
      return item;
    }

    return item;
  });

  // If the table grid relied purely on closed <path> rectangles for the bottom row,
  // add an explicit divider line at insertY and bottom border at insertY + dy
  if (!hasBottomHorizontalLine) {
    extraItems.push({
      uid: `tdiv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      tag: 'line',
      layer: table.templateLayer,
      color: table.templateStroke,
      isMask: false,
      attrs: {
        x1: table.minX.toFixed(3),
        y1: insertY.toFixed(3),
        x2: table.maxX.toFixed(3),
        y2: insertY.toFixed(3),
        stroke: table.templateStroke,
        'stroke-width': table.templateStrokeWidth,
        'stroke-linecap': 'round',
        'data-layer': table.templateLayer,
      },
      textContent: '',
    });
  }

  const nextViewBox: [number, number, number, number] = [
    viewBox[0],
    viewBox[1],
    viewBox[2],
    Number((viewBox[3] + dy).toFixed(2)),
  ];

  return {
    items: [...nextItems, ...extraItems],
    viewBox: nextViewBox,
  };
}

export function deleteRowFromTableInSvg(
  items: SvgElemItem[],
  viewBox: [number, number, number, number],
  table: ExtractedTableGrid,
  rowIndex: number,
): { items: SvgElemItem[]; viewBox: [number, number, number, number] } {
  if (rowIndex < 0 || rowIndex >= table.rowsCount || !table.deletableRows[rowIndex]) {
    return { items, viewBox };
  }

  const yTop = table.rowYs[rowIndex];
  const yBot = table.rowYs[rowIndex + 1];
  const rowH = Number((yBot - yTop).toFixed(3));
  const dy = -rowH;
  const threshold = yBot - 0.8;

  const rowTextUids = new Set<string>();
  for (const cell of table.cellsByRow[rowIndex] || []) {
    for (const u of cell.textUids) rowTextUids.add(u);
  }

  const nextItems: SvgElemItem[] = [];

  for (const item of items) {
    if (rowTextUids.has(item.uid)) continue;

    if (item.tag === 'line') {
      const x1 = Number.parseFloat(item.attrs.x1 || '0');
      const y1 = Number.parseFloat(item.attrs.y1 || '0');
      const x2 = Number.parseFloat(item.attrs.x2 || '0');
      const y2 = Number.parseFloat(item.attrs.y2 || '0');
      const isH = Math.abs(y1 - y2) <= 0.4;

      if (isH) {
        const yAvg = (y1 + y2) / 2;
        const xMin = Math.min(x1, x2);
        const xMax = Math.max(x1, x2);
        if (
          Math.abs(yAvg - yBot) <= 0.85 &&
          xMax > table.minX - 1 &&
          xMin < table.maxX + 1
        ) {
          // Remove bottom border of deleted row (keeping yTop intact)
          continue;
        }
        if (yAvg > yBot + 0.8) {
          nextItems.push({
            ...item,
            attrs: {
              ...item.attrs,
              y1: (y1 + dy).toFixed(3),
              y2: (y2 + dy).toFixed(3),
            },
          });
          continue;
        }
        nextItems.push(item);
        continue;
      }

      const nextY1 = y1 >= threshold ? Number((y1 + dy).toFixed(3)) : y1;
      const nextY2 = y2 >= threshold ? Number((y2 + dy).toFixed(3)) : y2;
      if (Math.abs(nextY2 - nextY1) < 0.3) continue;
      nextItems.push({
        ...item,
        attrs: { ...item.attrs, y1: String(nextY1), y2: String(nextY2) },
      });
      continue;
    }

    if (item.tag === 'path' && item.attrs.d) {
      const shiftedD = shiftPathVertical(item.attrs.d, threshold, dy);
      nextItems.push({ ...item, attrs: { ...item.attrs, d: shiftedD } });
      continue;
    }

    if (item.tag === 'rect') {
      const ry = Number.parseFloat(item.attrs.y || '0');
      const rh = Number.parseFloat(item.attrs.height || '0');
      if (ry > yBot + 0.8) {
        nextItems.push({ ...item, attrs: { ...item.attrs, y: (ry + dy).toFixed(3) } });
        continue;
      }
      if (ry + rh >= threshold) {
        const nh = rh + dy;
        if (nh <= 0.5) continue;
        nextItems.push({ ...item, attrs: { ...item.attrs, height: nh.toFixed(3) } });
        continue;
      }
      nextItems.push(item);
      continue;
    }

    if (item.tag === 'text') {
      const ty = Number.parseFloat(item.attrs.y || '0');
      if (ty > yBot + 0.8) {
        const nextAttrs: Record<string, string> = { ...item.attrs, y: (ty + dy).toFixed(3) };
        const tr = shiftTransformPivot(item.attrs.transform, dy);
        if (tr) nextAttrs.transform = tr;
        nextItems.push({ ...item, attrs: nextAttrs });
        continue;
      }
      nextItems.push(item);
      continue;
    }

    nextItems.push(item);
  }

  const nextViewBox: [number, number, number, number] = [
    viewBox[0],
    viewBox[1],
    viewBox[2],
    Math.max(10, Number((viewBox[3] + dy).toFixed(2))),
  ];

  return { items: nextItems, viewBox: nextViewBox };
}
