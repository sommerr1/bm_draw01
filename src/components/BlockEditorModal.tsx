import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  Italic,
  MousePointerClick,
  Plus,
  RotateCcw,
  SquareDashedMousePointer,
  Table2,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  EyeOff,
} from 'lucide-react';
import {
  appendRowToTableInSvg,
  applyCellValueToSvgItems,
  deleteRowFromTableInSvg,
  extractTablesFromSvgItems,
  type ExtractedTableGrid,
  type SvgElemItem,
  type TableGridCell,
} from '../utils/svgTableModel';

type EditorTool = 'box' | 'click' | 'mask' | 'text';
type EditorViewMode = 'table' | 'vector';

interface DocSnapshot {
  items: SvgElemItem[];
  viewBox: [number, number, number, number];
}

interface BlockEditorModalProps {
  title: string;
  initialSvg: string;
  initialTool?: EditorTool;
  initialViewMode?: EditorViewMode;
  autoFitTextViewBox?: boolean;
  defaultFontFamily?: string;
  defaultFontItalic?: boolean;
  onClose: () => void;
  onSave: (nextSvg: string, dimensionsMm?: { widthMm: number; heightMm: number }) => void;
}

function parseSvgString(svgStr: string): {
  viewBox: [number, number, number, number];
  items: SvgElemItem[];
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgStr, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) {
    return { viewBox: [0, 0, 100, 100], items: [] };
  }

  const vbParts = (svgEl.getAttribute('viewBox') || '0 0 100 100')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const viewBox: [number, number, number, number] =
    vbParts.length === 4 && vbParts.every((n) => Number.isFinite(n))
      ? [vbParts[0], vbParts[1], vbParts[2], vbParts[3]]
      : [0, 0, 100, 100];

  const items: SvgElemItem[] = [];
  let seq = 1;
  const supported = new Set(['line', 'path', 'circle', 'ellipse', 'polyline', 'polygon', 'text', 'rect']);

  Array.from(svgEl.children).forEach((child) => {
    const tag = child.tagName.toLowerCase();
    if (!supported.has(tag)) return;

    const attrs: Record<string, string> = {};
    for (const attr of Array.from(child.attributes)) {
      attrs[attr.name] = attr.value;
    }

    const isMask = attrs['data-mask'] === 'true';
    const layer = isMask ? 'Белые маски' : attrs['data-layer'] || '0';
    const color = attrs.stroke || attrs.fill || '#111827';

    items.push({
      uid: `el_${seq++}`,
      tag,
      layer,
      color,
      isMask,
      attrs,
      textContent: child.textContent || '',
    });
  });

  return { viewBox, items };
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function serializeSvg(
  viewBox: [number, number, number, number],
  items: SvgElemItem[],
): string {
  const [vx, vy, vw, vh] = viewBox;
  const body = items
    .map((item) => {
      const attrStr = Object.entries(item.attrs)
        .map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`)
        .join(' ');
      if (item.tag === 'text') {
        return `<text ${attrStr}>${escapeXmlAttr(item.textContent)}</text>`;
      }
      return `<${item.tag} ${attrStr} />`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}mm" height="${vh}mm">${body}</svg>`;
}

function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rx1: number,
  ry1: number,
  rx2: number,
  ry2: number,
): boolean {
  // Liang-Barsky clipping check
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const checks = [
    [-dx, x1 - rx1],
    [dx, rx2 - x1],
    [-dy, y1 - ry1],
    [dy, ry2 - y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

const KEBAB_TO_CAMEL_ATTR: Record<string, string> = {
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-style': 'fontStyle',
  'font-weight': 'fontWeight',
  'text-anchor': 'textAnchor',
};

function toReactSvgProps(attrs: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    const reactKey = KEBAB_TO_CAMEL_ATTR[k] || k;
    out[reactKey] = v;
  }
  return out;
}

function parseRotateAngle(transform?: string): number {
  if (!transform) return 0;
  const m = transform.match(/rotate\(\s*([-+]?\d*\.?\d+)/i);
  if (!m) return 0;
  const n = Number.parseFloat(m[1]);
  return Number.isFinite(n) ? n : 0;
}

function buildRotateTransform(angle: number, x: string, y: string): string | undefined {
  if (Math.abs(angle) <= 0.05) return undefined;
  return `rotate(${Number(angle.toFixed(2))} ${x} ${y})`;
}

export const BlockEditorModal: React.FC<BlockEditorModalProps> = ({
  title,
  initialSvg,
  initialTool = 'box',
  initialViewMode,
  autoFitTextViewBox = false,
  defaultFontFamily,
  defaultFontItalic,
  onClose,
  onSave,
}) => {
  const parsedInitial = useMemo(() => parseSvgString(initialSvg), [initialSvg]);
  const initialExtracted = useMemo(
    () => extractTablesFromSvgItems(parsedInitial.items),
    [parsedInitial.items],
  );
  const [docState, setDocState] = useState<DocSnapshot>({
    items: parsedInitial.items,
    viewBox: parsedInitial.viewBox,
  });
  const [history, setHistory] = useState<DocSnapshot[]>([]);
  const [viewMode, setViewMode] = useState<EditorViewMode>(() => {
    if (initialViewMode === 'table' && initialExtracted.tables.length > 0) return 'table';
    if (initialViewMode === 'vector') return 'vector';
    if (initialExtracted.tables.length > 0 && initialTool === 'box') return 'table';
    return 'vector';
  });
  const [tool, setTool] = useState<EditorTool>(initialTool);
  const [zoom, setZoom] = useState<number>(1);
  const [hoveredUid, setHoveredUid] = useState<string | null>(null);
  const [selectedTextUid, setSelectedTextUid] = useState<string | null>(() =>
    initialTool === 'text' ? parsedInitial.items.find((i) => i.tag === 'text')?.uid || null : null,
  );
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [textDrag, setTextDrag] = useState<{
    uid: string;
    pointerId: number;
    startSvgX: number;
    startSvgY: number;
    origX: number;
    origY: number;
    angle: number;
    moved: boolean;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const contentGroupRef = useRef<SVGGElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const historyGroupUidRef = useRef<string | null>(null);

  const items = docState.items;
  const viewBox = docState.viewBox;
  const [vx, vy, vw, vh] = viewBox;

  const extractedTables = useMemo(() => extractTablesFromSvgItems(items), [items]);
  const hasTables = extractedTables.tables.length > 0;

  const pushSnapshot = useCallback(
    (updater: (prev: DocSnapshot) => DocSnapshot) => {
      historyGroupUidRef.current = null;
      setDocState((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        setHistory((h) => [...h.slice(-29), prev]);
        return next;
      });
    },
    [],
  );

  const pushItems = useCallback(
    (updater: (prev: SvgElemItem[]) => SvgElemItem[]) => {
      pushSnapshot((prev) => {
        const nextItems = updater(prev.items);
        if (nextItems === prev.items) return prev;
        return { ...prev, items: nextItems };
      });
    },
    [pushSnapshot],
  );

  const handleUndo = useCallback(() => {
    historyGroupUidRef.current = null;
    setHistory((h) => {
      if (h.length === 0) return h;
      const previous = h[h.length - 1];
      setDocState(previous);
      return h.slice(0, -1);
    });
  }, []);

  const handleReset = () => {
    setSelectedTextUid(null);
    pushSnapshot(() => ({
      items: parsedInitial.items,
      viewBox: parsedInitial.viewBox,
    }));
  };

  useEffect(() => {
    if (initialTool === 'text' && selectedTextUid) {
      const t = setTimeout(() => {
        textInputRef.current?.focus();
        textInputRef.current?.select();
      }, 30);
      return () => clearTimeout(t);
    }
    return undefined;
    // Focus initial text only on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        e.stopPropagation();
        if (inInput) {
          target.blur();
          return;
        }
        if (selectedTextUid) {
          setSelectedTextUid(null);
          return;
        }
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        if (inInput) return;
        e.preventDefault();
        e.stopPropagation();
        handleUndo();
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !inInput &&
        tool === 'text' &&
        selectedTextUid
      ) {
        e.preventDefault();
        e.stopPropagation();
        const delUid = selectedTextUid;
        setSelectedTextUid(null);
        pushItems((prev) => prev.filter((it) => it.uid !== delUid));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, handleUndo, selectedTextUid, tool, pushItems]);

  const layerSummary = useMemo(() => {
    const map = new Map<string, { count: number; isMask: boolean }>();
    for (const item of items) {
      const prev = map.get(item.layer) || { count: 0, isMask: item.isMask };
      prev.count += 1;
      map.set(item.layer, prev);
    }
    return Array.from(map.entries()).map(([name, info]) => ({
      name,
      count: info.count,
      isMask: info.isMask,
    }));
  }, [items]);

  const clientToSvgCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const mapped = pt.matrixTransform(ctm.inverse());
    return { x: mapped.x, y: mapped.y };
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (tool === 'click') return;
    if (tool === 'text') {
      setSelectedTextUid(null);
      return;
    }
    const pt = clientToSvgCoords(e.clientX, e.clientY);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (textDrag) {
      const pt = clientToSvgCoords(e.clientX, e.clientY);
      if (!pt) return;
      const dx = pt.x - textDrag.startSvgX;
      const dy = pt.y - textDrag.startSvgY;
      if (!textDrag.moved && Math.hypot(dx, dy) < 0.35) return;

      const nextX = (textDrag.origX + dx).toFixed(3);
      const nextY = (textDrag.origY + dy).toFixed(3);
      const nextTransform = buildRotateTransform(textDrag.angle, nextX, nextY);

      if (!textDrag.moved) {
        historyGroupUidRef.current = null;
        setDocState((prev) => {
          setHistory((h) => [...h.slice(-29), prev]);
          return {
            ...prev,
            items: prev.items.map((it) => {
              if (it.uid !== textDrag.uid) return it;
              const nextAttrs: Record<string, string> = { ...it.attrs, x: nextX, y: nextY };
              if (nextTransform) nextAttrs.transform = nextTransform;
              else delete nextAttrs.transform;
              return { ...it, attrs: nextAttrs };
            }),
          };
        });
        setTextDrag((prev) => (prev ? { ...prev, moved: true } : null));
      } else {
        setDocState((prev) => ({
          ...prev,
          items: prev.items.map((it) => {
            if (it.uid !== textDrag.uid) return it;
            const nextAttrs: Record<string, string> = { ...it.attrs, x: nextX, y: nextY };
            if (nextTransform) nextAttrs.transform = nextTransform;
            else delete nextAttrs.transform;
            return { ...it, attrs: nextAttrs };
          }),
        }));
      }
      return;
    }

    if (!dragBox) return;
    const pt = clientToSvgCoords(e.clientX, e.clientY);
    if (!pt) return;
    setDragBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (textDrag) {
      if (e.currentTarget.hasPointerCapture(textDrag.pointerId)) {
        e.currentTarget.releasePointerCapture(textDrag.pointerId);
      }
      const wasMoved = textDrag.moved;
      setTextDrag(null);
      if (!wasMoved) {
        setTimeout(() => textInputRef.current?.focus(), 0);
      }
      return;
    }

    if (!dragBox) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const minX = Math.min(dragBox.startX, dragBox.curX);
    const minY = Math.min(dragBox.startY, dragBox.curY);
    const maxX = Math.max(dragBox.startX, dragBox.curX);
    const maxY = Math.max(dragBox.startY, dragBox.curY);
    const w = maxX - minX;
    const h = maxY - minY;
    setDragBox(null);

    if (w < 0.8 && h < 0.8) return;

    if (tool === 'mask') {
      const maskItem: SvgElemItem = {
        uid: `mask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        tag: 'rect',
        layer: 'Белые маски',
        color: '#FFFFFF',
        isMask: true,
        attrs: {
          x: minX.toFixed(3),
          y: minY.toFixed(3),
          width: w.toFixed(3),
          height: h.toFixed(3),
          fill: '#FFFFFF',
          stroke: 'none',
          'data-mask': 'true',
        },
        textContent: '',
      };
      pushItems((prev) => [...prev, maskItem]);
      return;
    }

    if (tool === 'box') {
      const svg = svgRef.current;
      const grp = contentGroupRef.current;
      if (!svg || !grp) return;

      const svgScreen = svg.getScreenCTM();
      if (!svgScreen) return;
      const svgInv = svgScreen.inverse();

      const toDelete = new Set<string>();
      const domChildren = Array.from(grp.children) as SVGGraphicsElement[];

      for (const el of domChildren) {
        const uid = el.getAttribute('data-uid');
        if (!uid) continue;
        const item = items.find((i) => i.uid === uid);
        if (!item || item.isMask) continue;

        if (item.tag === 'line') {
          const x1 = Number.parseFloat(item.attrs.x1 || '0');
          const y1 = Number.parseFloat(item.attrs.y1 || '0');
          const x2 = Number.parseFloat(item.attrs.x2 || '0');
          const y2 = Number.parseFloat(item.attrs.y2 || '0');
          if (segmentIntersectsRect(x1, y1, x2, y2, minX, minY, maxX, maxY)) {
            toDelete.add(uid);
          }
          continue;
        }

        try {
          const bbox = el.getBBox();
          const elCtm = el.getScreenCTM();
          if (!elCtm) continue;
          const relMatrix = svgInv.multiply(elCtm);

          const corners = [
            new DOMPoint(bbox.x, bbox.y).matrixTransform(relMatrix),
            new DOMPoint(bbox.x + bbox.width, bbox.y).matrixTransform(relMatrix),
            new DOMPoint(bbox.x + bbox.width, bbox.y + bbox.height).matrixTransform(relMatrix),
            new DOMPoint(bbox.x, bbox.y + bbox.height).matrixTransform(relMatrix),
          ];
          const bMinX = Math.min(...corners.map((c) => c.x));
          const bMaxX = Math.max(...corners.map((c) => c.x));
          const bMinY = Math.min(...corners.map((c) => c.y));
          const bMaxY = Math.max(...corners.map((c) => c.y));

          if (!(bMaxX < minX || bMinX > maxX || bMaxY < minY || bMinY > maxY)) {
            toDelete.add(uid);
          }
        } catch {
          // Ignore non-measurable elements
        }
      }

      if (toDelete.size > 0) {
        pushItems((prev) => prev.filter((it) => !toDelete.has(it.uid)));
      }
    }
  };

  const handleElementClick = (uid: string) => {
    if (tool !== 'click') return;
    pushItems((prev) => prev.filter((it) => it.uid !== uid));
    setHoveredUid(null);
  };

  const handleDeleteLayer = (layerName: string) => {
    pushItems((prev) => prev.filter((it) => it.layer !== layerName));
  };

  const handleDeleteAllTexts = () => {
    setSelectedTextUid(null);
    pushItems((prev) => prev.filter((it) => it.tag !== 'text'));
  };

  const textItems = useMemo(() => items.filter((i) => i.tag === 'text'), [items]);
  const textCount = textItems.length;
  const selectedTextItem = useMemo(
    () => textItems.find((t) => t.uid === selectedTextUid) || null,
    [textItems, selectedTextUid],
  );

  const updateSelectedText = useCallback(
    (
      uid: string,
      patch: {
        textContent?: string;
        fontSize?: number;
        angle?: number;
        color?: string;
        bold?: boolean;
        italic?: boolean;
        anchor?: 'start' | 'middle' | 'end';
      },
      mergeHistoryGroup = true,
    ) => {
      setDocState((prev) => {
        if (!mergeHistoryGroup || historyGroupUidRef.current !== uid) {
          setHistory((h) => [...h.slice(-29), prev]);
          historyGroupUidRef.current = mergeHistoryGroup ? uid : null;
        }
        return {
          ...prev,
          items: prev.items.map((it) => {
            if (it.uid !== uid) return it;
            const nextAttrs: Record<string, string> = { ...it.attrs };
            if (patch.fontSize !== undefined && Number.isFinite(patch.fontSize)) {
              const clamped = Math.max(1.2, Math.min(40, patch.fontSize)).toFixed(2);
              nextAttrs['font-size'] = clamped;
              nextAttrs['data-base-font-size'] = clamped;
            }
            if (patch.angle !== undefined && Number.isFinite(patch.angle)) {
              const tx = nextAttrs.x || '0';
              const ty = nextAttrs.y || '0';
              const tr = buildRotateTransform(patch.angle, tx, ty);
              if (tr) nextAttrs.transform = tr;
              else delete nextAttrs.transform;
            }
            if (patch.color !== undefined) {
              nextAttrs.fill = patch.color;
            }
            if (patch.bold !== undefined) {
              if (patch.bold) nextAttrs['font-weight'] = 'bold';
              else delete nextAttrs['font-weight'];
            }
            if (patch.italic !== undefined) {
              if (patch.italic) nextAttrs['font-style'] = 'italic';
              else delete nextAttrs['font-style'];
            }
            if (patch.anchor !== undefined) {
              nextAttrs['text-anchor'] = patch.anchor;
            }
            return {
              ...it,
              color: patch.color ?? it.color,
              attrs: nextAttrs,
              textContent: patch.textContent !== undefined ? patch.textContent : it.textContent,
            };
          }),
        };
      });
    },
    [],
  );

  const handleUpdateTableCell = useCallback(
    (table: ExtractedTableGrid, cell: TableGridCell, nextVal: string) => {
      setDocState((prev) => {
        if (historyGroupUidRef.current !== cell.key) {
          setHistory((h) => [...h.slice(-29), prev]);
          historyGroupUidRef.current = cell.key;
        }
        const nextItems = applyCellValueToSvgItems(prev.items, table, cell, nextVal, {
          fontFamily: defaultFontFamily,
          fontItalic: defaultFontItalic,
        });
        return { ...prev, items: nextItems };
      });
    },
    [defaultFontFamily, defaultFontItalic],
  );

  const handleAppendTableRow = useCallback(
    (table: ExtractedTableGrid) => {
      pushSnapshot((prev) => appendRowToTableInSvg(prev.items, prev.viewBox, table));
    },
    [pushSnapshot],
  );

  const handleDeleteTableRow = useCallback(
    (table: ExtractedTableGrid, rowIndex: number) => {
      pushSnapshot((prev) => deleteRowFromTableInSvg(prev.items, prev.viewBox, table, rowIndex));
    },
    [pushSnapshot],
  );

  const handleSaveChanges = () => {
    if (autoFitTextViewBox && contentGroupRef.current && items.length > 0) {
      try {
        const bbox = contentGroupRef.current.getBBox();
        if (bbox.width > 0.5 && bbox.height > 0.5) {
          const padX = Math.max(4, bbox.width * 0.12);
          const padY = Math.max(3, bbox.height * 0.25);
          const nextVx = Number((bbox.x - padX).toFixed(2));
          const nextVy = Number((bbox.y - padY).toFixed(2));
          const nextVw = Math.max(16, Number((bbox.width + padX * 2).toFixed(2)));
          const nextVh = Math.max(9, Number((bbox.height + padY * 2).toFixed(2)));
          onSave(serializeSvg([nextVx, nextVy, nextVw, nextVh], items), {
            widthMm: nextVw,
            heightMm: nextVh,
          });
          return;
        }
      } catch {
        // Fallback to current viewBox
      }
    }

    const sizeChanged =
      Math.abs(viewBox[2] - parsedInitial.viewBox[2]) > 0.05 ||
      Math.abs(viewBox[3] - parsedInitial.viewBox[3]) > 0.05;

    onSave(
      serializeSvg(viewBox, items),
      sizeChanged ? { widthMm: viewBox[2], heightMm: viewBox[3] } : undefined,
    );
  };

  const handleAddText = () => {
    const cx = (vx + vw / 2).toFixed(3);
    const cy = (vy + vh / 2).toFixed(3);
    const sampleSize = textItems[0]?.attrs['font-size'] || '3.50';
    const uid = `txt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const attrs: Record<string, string> = {
      x: cx,
      y: cy,
      'font-family': defaultFontFamily || textItems[0]?.attrs['font-family'] || 'DejaVu Sans, sans-serif',
      'font-size': sampleSize,
      'data-base-font-size': sampleSize,
      fill: '#111827',
      'text-anchor': 'middle',
      'data-layer': 'Текст',
    };
    if (defaultFontItalic) {
      attrs['font-style'] = 'italic';
    }
    const newItem: SvgElemItem = {
      uid,
      tag: 'text',
      layer: 'Текст',
      color: '#111827',
      isMask: false,
      attrs,
      textContent: 'Надпись',
    };
    pushItems((prev) => [...prev, newItem]);
    setTool('text');
    setSelectedTextUid(uid);
    setTimeout(() => {
      textInputRef.current?.focus();
      textInputRef.current?.select();
    }, 20);
  };

  const hitStroke = Math.max(1.2, Math.max(vw, vh) * 0.012);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-lg shadow-2xl w-full max-w-6xl h-[88vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="h-13 px-5 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 truncate">
              Редактор блока: {title}
            </h3>
            <span className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
              {vw} × {vh} мм · {items.length} эл.
            </span>
            {hasTables && (
              <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md border border-slate-200 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    viewMode === 'table'
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Таблица (ячейки)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('vector')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    viewMode === 'vector'
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <SquareDashedMousePointer className="w-3.5 h-3.5" />
                  <span>Вектор (чертёж)</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleUndo}
              disabled={history.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span>Отменить</span>
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={history.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Сбросить</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded transition-colors cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={handleSaveChanges}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors cursor-pointer"
            >
              Применить изменения
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="p-1.5 text-slate-500 hover:text-slate-800 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {viewMode === 'table' && hasTables ? (
          <div className="flex-1 overflow-auto bg-slate-100 p-6">
            <div className="max-w-5xl mx-auto space-y-6">
              {extractedTables.outsideTextUids.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5 shadow-xs">
                  <div className="text-xs font-semibold text-slate-800">
                    Заголовки и примечания вне сетки ({extractedTables.outsideTextUids.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {extractedTables.outsideTextUids.map((uid) => {
                      const tItem = items.find((i) => i.uid === uid);
                      if (!tItem) return null;
                      return (
                        <div key={uid} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={tItem.textContent}
                            onChange={(e) =>
                              updateSelectedText(uid, { textContent: e.target.value })
                            }
                            className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 focus:bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                          />
                          <button
                            type="button"
                            title="Удалить надпись"
                            onClick={() => pushItems((prev) => prev.filter((it) => it.uid !== uid))}
                            className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {extractedTables.tables.map((tbl, tIdx) => (
                <div
                  key={tbl.id}
                  className="bg-white border border-slate-300 rounded-lg shadow-xs overflow-hidden"
                >
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 text-xs">
                      <span className="font-semibold text-slate-900">
                        {extractedTables.tables.length > 1
                          ? `Таблица #${tIdx + 1}`
                          : 'Таблица целиком'}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {tbl.rowsCount} стр. × {tbl.colsCount} кол.
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleAppendTableRow(tbl)}
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Добавить строку</span>
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <tbody>
                        {tbl.cellsByRow.map((rowCells, rIdx) => {
                          const canDeleteRow = tbl.deletableRows[rIdx];
                          return (
                            <tr
                              key={`${tbl.id}_r_${rIdx}`}
                              className="group hover:bg-blue-50/20"
                            >
                              {rowCells.map((cell) => {
                                const lineCount = Math.max(1, cell.value.split('\n').length);
                                const isNumeric =
                                  !cell.isHeaderLike &&
                                  cell.value.trim().length > 0 &&
                                  /^[\d.,\s+-]+$/.test(cell.value.trim());
                                return (
                                  <td
                                    key={cell.key}
                                    rowSpan={cell.rowSpan}
                                    colSpan={cell.colSpan}
                                    className={`border border-slate-300 p-0 align-middle ${
                                      cell.isHeaderLike ? 'bg-slate-100/90' : 'bg-white'
                                    }`}
                                    style={{
                                      minWidth: `${Math.max(46, Math.round((cell.x2 - cell.x1) * 1.4))}px`,
                                    }}
                                  >
                                    <textarea
                                      rows={lineCount}
                                      value={cell.value}
                                      placeholder="—"
                                      onChange={(e) =>
                                        handleUpdateTableCell(tbl, cell, e.target.value)
                                      }
                                      className={`w-full px-2 py-1.5 bg-transparent focus:bg-blue-50/40 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-600 resize-none leading-snug ${
                                        cell.isHeaderLike
                                          ? 'font-semibold text-slate-900 text-center'
                                          : isNumeric
                                            ? 'font-mono tabular-nums text-slate-800'
                                            : 'text-slate-900'
                                      }`}
                                    />
                                  </td>
                                );
                              })}
                              <td className="border border-slate-200 bg-slate-50/60 w-9 px-1 text-center align-middle">
                                {canDeleteRow ? (
                                  <button
                                    type="button"
                                    title="Удалить строку"
                                    onClick={() => handleDeleteTableRow(tbl, rIdx)}
                                    className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
        <div className="flex-1 flex min-h-0">
          {/* Left Tools & Layers */}
          <aside className="w-72 bg-white border-r border-slate-200 p-4 flex flex-col gap-4 overflow-y-auto shrink-0">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-800">Инструмент</div>
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setTool('text');
                    historyGroupUidRef.current = null;
                  }}
                  className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors cursor-pointer ${
                    tool === 'text'
                      ? 'bg-blue-50 border-blue-600 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Type className="w-4 h-4 shrink-0" />
                  <span>Редактировать текст</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTool('box');
                    setSelectedTextUid(null);
                  }}
                  className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors cursor-pointer ${
                    tool === 'box'
                      ? 'bg-blue-50 border-blue-600 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <SquareDashedMousePointer className="w-4 h-4 shrink-0" />
                  <span>Удалить рамкой</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTool('click');
                    setSelectedTextUid(null);
                  }}
                  className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors cursor-pointer ${
                    tool === 'click'
                      ? 'bg-blue-50 border-blue-600 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <MousePointerClick className="w-4 h-4 shrink-0" />
                  <span>Удалить кликом</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTool('mask');
                    setSelectedTextUid(null);
                  }}
                  className={`flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md border text-left transition-colors cursor-pointer ${
                    tool === 'mask'
                      ? 'bg-blue-50 border-blue-600 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Eraser className="w-4 h-4 shrink-0" />
                  <span>Белая маска (замазка)</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed pt-0.5">
                {tool === 'text' &&
                  'Нажмите на любой размер или подпись (или выберите в списке ниже), чтобы изменить текст, размер, поворот или перетащить мышкой.'}
                {tool === 'box' &&
                  'Протяните рамку над ненужными размерами или линиями. Двойной клик по надписи сразу откроет её правку.'}
                {tool === 'click' &&
                  'Наведите и нажмите на любую линию, текст или белую маску, чтобы удалить её.'}
                {tool === 'mask' &&
                  'Нарисуйте белый прямоугольник поверх участка, чтобы скрыть край длинной линии или сложный фрагмент.'}
              </p>
            </div>

            {tool === 'text' && (
              <div className="border-t border-slate-200 pt-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">Правка текста</span>
                  <button
                    type="button"
                    onClick={handleAddText}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Добавить текст</span>
                  </button>
                </div>

                {selectedTextItem ? (
                  <div className="p-2.5 rounded-md border border-blue-300 bg-blue-50/40 space-y-2.5">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-700">
                        Текст надписи
                      </label>
                      <input
                        ref={textInputRef}
                        type="text"
                        value={selectedTextItem.textContent}
                        onChange={(e) =>
                          updateSelectedText(selectedTextItem.uid, { textContent: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            historyGroupUidRef.current = null;
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-700">
                          Высота (мм)
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          min="1.2"
                          max="40"
                          value={Number.parseFloat(selectedTextItem.attrs['font-size'] || '3.5')}
                          onChange={(e) =>
                            updateSelectedText(selectedTextItem.uid, {
                              fontSize: Number.parseFloat(e.target.value),
                            })
                          }
                          className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-700">
                          Поворот (°)
                        </label>
                        <input
                          type="number"
                          step="15"
                          min="-180"
                          max="180"
                          value={Math.round(parseRotateAngle(selectedTextItem.attrs.transform))}
                          onChange={(e) =>
                            updateSelectedText(selectedTextItem.uid, {
                              angle: Number.parseFloat(e.target.value) || 0,
                            })
                          }
                          className="w-full px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          title="Жирный"
                          aria-pressed={selectedTextItem.attrs['font-weight'] === 'bold'}
                          onClick={() =>
                            updateSelectedText(
                              selectedTextItem.uid,
                              { bold: selectedTextItem.attrs['font-weight'] !== 'bold' },
                              false,
                            )
                          }
                          className={`p-1 rounded border cursor-pointer ${
                            selectedTextItem.attrs['font-weight'] === 'bold'
                              ? 'bg-blue-100 border-blue-500 text-blue-800'
                              : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          <Bold className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          title="Курсив"
                          aria-pressed={selectedTextItem.attrs['font-style'] === 'italic'}
                          onClick={() =>
                            updateSelectedText(
                              selectedTextItem.uid,
                              { italic: selectedTextItem.attrs['font-style'] !== 'italic' },
                              false,
                            )
                          }
                          className={`p-1 rounded border cursor-pointer ${
                            selectedTextItem.attrs['font-style'] === 'italic'
                              ? 'bg-blue-100 border-blue-500 text-blue-800'
                              : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          <Italic className="w-3 h-3" />
                        </button>
                        <span className="text-slate-300 px-0.5">|</span>
                        {(
                          [
                            { id: 'start', icon: AlignLeft, label: 'По левому краю' },
                            { id: 'middle', icon: AlignCenter, label: 'По центру' },
                            { id: 'end', icon: AlignRight, label: 'По правому краю' },
                          ] as const
                        ).map((al) => {
                          const Icon = al.icon;
                          const curAnchor = selectedTextItem.attrs['text-anchor'] || 'start';
                          return (
                            <button
                              key={al.id}
                              type="button"
                              title={al.label}
                              onClick={() =>
                                updateSelectedText(selectedTextItem.uid, { anchor: al.id }, false)
                              }
                              className={`p-1 rounded border cursor-pointer ${
                                curAnchor === al.id
                                  ? 'bg-blue-100 border-blue-500 text-blue-800'
                                  : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              <Icon className="w-3 h-3" />
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-1">
                        {['#111827', '#1D4ED8', '#DC2626', '#475569'].map((col) => {
                          const isCur = (selectedTextItem.attrs.fill || '#111827').toUpperCase() === col.toUpperCase();
                          return (
                            <button
                              key={col}
                              type="button"
                              title={`Цвет ${col}`}
                              onClick={() =>
                                updateSelectedText(selectedTextItem.uid, { color: col }, false)
                              }
                              style={{ backgroundColor: col }}
                              className={`w-4 h-4 rounded-sm border cursor-pointer ${
                                isCur ? 'ring-2 ring-blue-500 ring-offset-1 border-white' : 'border-slate-300'
                              }`}
                            />
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1 pt-0.5">
                      <div className="flex items-center gap-1">
                        {[0, -90, 90].map((ang) => (
                          <button
                            key={ang}
                            type="button"
                            onClick={() =>
                              updateSelectedText(selectedTextItem.uid, { angle: ang }, false)
                            }
                            className="px-1.5 py-0.5 text-[11px] font-mono tabular-nums bg-white hover:bg-slate-100 border border-slate-300 rounded cursor-pointer"
                          >
                            {ang}°
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const delUid = selectedTextItem.uid;
                          setSelectedTextUid(null);
                          pushItems((prev) => prev.filter((it) => it.uid !== delUid));
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-50 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Удалить</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded px-2.5 py-2">
                    Кликните по любому тексту на чертеже или выберите его из списка ниже.
                  </p>
                )}

                {textItems.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-500">
                      Все надписи ({textItems.length})
                    </div>
                    <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                      {textItems.map((tItem) => {
                        const isSel = tItem.uid === selectedTextUid;
                        return (
                          <button
                            key={tItem.uid}
                            type="button"
                            onClick={() => {
                              historyGroupUidRef.current = null;
                              setSelectedTextUid(tItem.uid);
                              setTimeout(() => textInputRef.current?.focus(), 0);
                            }}
                            className={`w-full text-left px-2 py-1 rounded text-xs truncate border transition-colors cursor-pointer ${
                              isSel
                                ? 'bg-blue-50 border-blue-500 text-blue-900 font-medium'
                                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {tItem.textContent || '(пусто)'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-slate-200 pt-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">Слои блока</span>
                {textCount > 0 && (
                  <button
                    type="button"
                    onClick={handleDeleteAllTexts}
                    className="text-[11px] font-medium text-red-700 hover:underline cursor-pointer"
                  >
                    Удалить все тексты ({textCount})
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {layerSummary.map((layer) => (
                  <div
                    key={layer.name}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50/70 text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-medium text-slate-800">{layer.name}</span>
                      <span className="text-slate-400 font-mono tabular-nums ml-1.5">
                        {layer.count}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteLayer(layer.name)}
                      title={`Удалить слой «${layer.name}»`}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] text-slate-600 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer shrink-0"
                    >
                      {layer.isMask ? <Trash2 className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </aside>

          {/* Interactive SVG Canvas */}
          <div className="flex-1 flex flex-col min-w-0 bg-slate-100">
            <div className="h-10 px-4 bg-white border-b border-slate-200 flex items-center justify-between text-xs shrink-0">
              <span className="text-slate-500">
                Колесо мыши или кнопки справа меняют масштаб просмотра · Ctrl+Z отменяет шаг
              </span>
              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  className="p-1 text-slate-700 hover:bg-slate-100 rounded cursor-pointer"
                  title="Уменьшить"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="w-12 text-center text-slate-700">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(6, Number((z + 0.25).toFixed(2))))}
                  className="p-1 text-slate-700 hover:bg-slate-100 rounded cursor-pointer"
                  title="Увеличить"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="px-2 py-0.5 text-[11px] font-sans text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                >
                  100%
                </button>
              </div>
            </div>

            <div
              className="flex-1 overflow-auto drafting-mat p-8 flex items-center justify-center"
              onWheel={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                }
                const delta = e.deltaY < 0 ? 0.15 : -0.15;
                setZoom((z) => Math.min(6, Math.max(0.5, Number((z + delta).toFixed(2)))));
              }}
            >
              <div
                className="bg-white border border-slate-300 shadow-lg select-none"
                style={{
                  width: `${Math.max(260, Math.min(760, vw * 3.2)) * zoom}px`,
                  aspectRatio: `${vw} / ${vh}`,
                }}
              >
                <svg
                  ref={svgRef}
                  viewBox={`${vx} ${vy} ${vw} ${vh}`}
                  className={`w-full h-full block ${
                    tool === 'click'
                      ? 'cursor-pointer'
                      : tool === 'text'
                        ? 'cursor-default'
                        : 'cursor-crosshair'
                  }`}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                >
                  <g ref={contentGroupRef}>
                    {items.map((item) => {
                      const isDeleteHovered = tool === 'click' && hoveredUid === item.uid;
                      const isTextHovered =
                        tool === 'text' && item.tag === 'text' && hoveredUid === item.uid;
                      const isTextSelected =
                        tool === 'text' && item.tag === 'text' && selectedTextUid === item.uid;
                      const canClickItem =
                        tool === 'click' || (tool === 'text' && item.tag === 'text');

                      const commonProps: Record<string, unknown> = {
                        ...toReactSvgProps(item.attrs),
                        'data-uid': item.uid,
                        pointerEvents: canClickItem ? 'auto' : 'none',
                        onMouseEnter: () => canClickItem && setHoveredUid(item.uid),
                        onMouseLeave: () => canClickItem && setHoveredUid(null),
                        onClick: (ev: React.MouseEvent) => {
                          if (tool === 'click') {
                            ev.stopPropagation();
                            handleElementClick(item.uid);
                          } else if (tool === 'text' && item.tag === 'text') {
                            ev.stopPropagation();
                          }
                        },
                      };

                      if (isDeleteHovered) {
                        if (item.tag === 'text') {
                          commonProps.fill = '#DC2626';
                        } else if (item.isMask) {
                          commonProps.stroke = '#DC2626';
                          commonProps.strokeWidth = String(hitStroke * 0.4);
                        } else {
                          commonProps.stroke = '#DC2626';
                        }
                      } else if (isTextSelected || isTextHovered) {
                        commonProps.fill = '#1D4ED8';
                      } else if (item.isMask) {
                        // Subtle preview outline while editing so masks remain visible
                        commonProps.stroke = '#CBD5E1';
                        commonProps.strokeWidth = String(Math.max(0.25, vw * 0.0015));
                        commonProps.strokeDasharray = '1.5 1.5';
                      }

                      if (item.tag === 'line') {
                        return (
                          <React.Fragment key={item.uid}>
                            <line
                              {...(commonProps as React.SVGProps<SVGLineElement>)}
                              pointerEvents="none"
                            />
                            {tool === 'click' && (
                              <line
                                x1={item.attrs.x1}
                                y1={item.attrs.y1}
                                x2={item.attrs.x2}
                                y2={item.attrs.y2}
                                stroke="transparent"
                                strokeWidth={hitStroke}
                                onMouseEnter={() => setHoveredUid(item.uid)}
                                onMouseLeave={() => setHoveredUid(null)}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleElementClick(item.uid);
                                }}
                              />
                            )}
                          </React.Fragment>
                        );
                      }

                      if (item.tag === 'path') {
                        return (
                          <React.Fragment key={item.uid}>
                            <path
                              {...(commonProps as React.SVGProps<SVGPathElement>)}
                              pointerEvents="none"
                            />
                            {tool === 'click' && (
                              <path
                                d={item.attrs.d}
                                fill="none"
                                stroke="transparent"
                                strokeWidth={hitStroke}
                                onMouseEnter={() => setHoveredUid(item.uid)}
                                onMouseLeave={() => setHoveredUid(null)}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleElementClick(item.uid);
                                }}
                              />
                            )}
                          </React.Fragment>
                        );
                      }

                      if (item.tag === 'circle') {
                        return (
                          <React.Fragment key={item.uid}>
                            <circle
                              {...(commonProps as React.SVGProps<SVGCircleElement>)}
                              pointerEvents="none"
                            />
                            {tool === 'click' && (
                              <circle
                                cx={item.attrs.cx}
                                cy={item.attrs.cy}
                                r={item.attrs.r}
                                fill="none"
                                stroke="transparent"
                                strokeWidth={hitStroke}
                                onMouseEnter={() => setHoveredUid(item.uid)}
                                onMouseLeave={() => setHoveredUid(null)}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleElementClick(item.uid);
                                }}
                              />
                            )}
                          </React.Fragment>
                        );
                      }

                      if (item.tag === 'text') {
                        return (
                          <text
                            key={item.uid}
                            {...(commonProps as React.SVGProps<SVGTextElement>)}
                            pointerEvents={
                              tool === 'click' || tool === 'text' || tool === 'box' ? 'auto' : 'none'
                            }
                            style={
                              tool === 'text'
                                ? {
                                    cursor: isTextSelected ? 'move' : 'pointer',
                                    textDecoration: isTextSelected ? 'underline' : undefined,
                                  }
                                : undefined
                            }
                            onDoubleClick={(ev) => {
                              if (tool === 'click') return;
                              ev.stopPropagation();
                              historyGroupUidRef.current = null;
                              setTool('text');
                              setSelectedTextUid(item.uid);
                              setTimeout(() => {
                                textInputRef.current?.focus();
                                textInputRef.current?.select();
                              }, 20);
                            }}
                            onPointerDown={(ev) => {
                              if (tool !== 'text' || ev.button !== 0) return;
                              ev.stopPropagation();
                              const pt = clientToSvgCoords(ev.clientX, ev.clientY);
                              historyGroupUidRef.current = null;
                              setSelectedTextUid(item.uid);
                              if (!pt || !svgRef.current) return;
                              svgRef.current.setPointerCapture(ev.pointerId);
                              setTextDrag({
                                uid: item.uid,
                                pointerId: ev.pointerId,
                                startSvgX: pt.x,
                                startSvgY: pt.y,
                                origX: Number.parseFloat(item.attrs.x || '0') || 0,
                                origY: Number.parseFloat(item.attrs.y || '0') || 0,
                                angle: parseRotateAngle(item.attrs.transform),
                                moved: false,
                              });
                            }}
                          >
                            {item.textContent}
                          </text>
                        );
                      }

                      if (item.tag === 'rect') {
                        return (
                          <rect
                            key={item.uid}
                            {...(commonProps as React.SVGProps<SVGRectElement>)}
                          />
                        );
                      }

                      if (item.tag === 'ellipse') {
                        return (
                          <ellipse
                            key={item.uid}
                            {...(commonProps as React.SVGProps<SVGEllipseElement>)}
                          />
                        );
                      }

                      if (item.tag === 'polyline') {
                        return (
                          <polyline
                            key={item.uid}
                            {...(commonProps as React.SVGProps<SVGPolylineElement>)}
                          />
                        );
                      }

                      if (item.tag === 'polygon') {
                        return (
                          <polygon
                            key={item.uid}
                            {...(commonProps as React.SVGProps<SVGPolygonElement>)}
                          />
                        );
                      }

                      return null;
                    })}
                  </g>

                  {/* Active Drag Selection / Mask Preview */}
                  {dragBox && (
                    <rect
                      x={Math.min(dragBox.startX, dragBox.curX)}
                      y={Math.min(dragBox.startY, dragBox.curY)}
                      width={Math.abs(dragBox.curX - dragBox.startX)}
                      height={Math.abs(dragBox.curY - dragBox.startY)}
                      fill={
                        tool === 'mask'
                          ? 'rgba(255, 255, 255, 0.85)'
                          : 'rgba(220, 38, 38, 0.12)'
                      }
                      stroke={tool === 'mask' ? '#1D4ED8' : '#DC2626'}
                      strokeWidth={Math.max(0.35, vw * 0.0025)}
                      strokeDasharray="2 1.5"
                      pointerEvents="none"
                    />
                  )}
                </svg>
              </div>
            </div>
          </div>
        </div>
        )}
      </div>
    </div>
  );
};
