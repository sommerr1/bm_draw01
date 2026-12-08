import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileDown,
  FilePlus2,
  Italic,
  Layers,
  Pencil,
  RotateCw,
  Table2,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import {
  applyFontStyleToSvg,
  DRAWING_FONT_PRESETS,
  getDrawingFontPreset,
  type DrawingFontId,
} from '../shared/drawingFonts';
import { BlockEditorModal } from './components/BlockEditorModal';
import {
  createPlacedBlockFromLibrary,
  KonvaSheetCanvas,
} from './components/KonvaSheetCanvas';
import { parseDxfInBrowser } from './utils/clientDxfFallback';
import { ensureDrawingFontLoaded } from './utils/fontLoader';
import type {
  DxfParseStats,
  ParsedBlock,
  ParseDxfResponse,
  PlacedBlock,
  SheetFormat,
  SheetOrientation,
  SheetPage,
} from './types/drawing';

type FilterKind = 'all' | 'Эскиз' | 'Таблица';

async function safeReadJsonResponse<T>(res: Response): Promise<{ ok: boolean; data?: T; errorText?: string; isHtml?: boolean }> {
  const text = await res.text();
  const trimmed = text.trim();
  const isHtml = trimmed.startsWith('<!') || trimmed.startsWith('<html') || trimmed.startsWith('<HTML');
  if (isHtml) {
    return {
      ok: false,
      isHtml: true,
      errorText: `Сервер вернул HTML вместо JSON (HTTP ${res.status} ${res.statusText}).`,
    };
  }
  try {
    const parsed = JSON.parse(text) as T & { error?: string; traceback?: string };
    if (!res.ok) {
      return {
        ok: false,
        data: parsed,
        errorText: parsed.error || `HTTP ${res.status} ${res.statusText}`,
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      errorText: `Некорректный ответ сервера (HTTP ${res.status}): ${trimmed.slice(0, 180)}`,
    };
  }
}

function getPageDimensionsMm(format: SheetFormat, orientation: SheetOrientation) {
  const base = format === 'A3' ? { w: 297, h: 420 } : { w: 210, h: 297 };
  return orientation === 'landscape'
    ? { widthMm: base.h, heightMm: base.w }
    : { widthMm: base.w, heightMm: base.h };
}

function createEmptySheet(index: number, format: SheetFormat = 'A4'): SheetPage {
  return {
    id: `sheet_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    title: `Лист ${index}`,
    format,
    orientation: 'portrait',
    blocks: [],
  };
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sheetRefs = useRef<Record<string, HTMLElement | null>>({});

  const [blocks, setBlocks] = useState<ParsedBlock[]>([]);
  const [parseStats, setParseStats] = useState<DxfParseStats | null>(null);
  const [filterKind, setFilterKind] = useState<FilterKind>('all');
  const [sidebarView, setSidebarView] = useState<'dxf' | 'sheets'>('dxf');
  const [collapsedDxfPages, setCollapsedDxfPages] = useState<Record<string, boolean>>({});
  const [collapsedSheets, setCollapsedSheets] = useState<Record<string, boolean>>({});
  const [isParsing, setIsParsing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    traceback?: string;
  } | null>(null);

  const [sheets, setSheets] = useState<SheetPage[]>(() => [createEmptySheet(1, 'A4')]);
  const [activeSheetId, setActiveSheetId] = useState<string>(() => sheets[0]?.id ?? '');
  const [selectedBlock, setSelectedBlock] = useState<{
    sheetId: string;
    instanceId: string;
  } | null>(null);
  const [clipboardBlock, setClipboardBlock] = useState<PlacedBlock | null>(null);
  const [pxPerMm, setPxPerMm] = useState<number>(2.5);
  const [fontId, setFontId] = useState<DrawingFontId>('dejavu');
  const [fontScale, setFontScale] = useState<number>(1);
  const [fontItalic, setFontItalic] = useState<boolean>(false);
  const [editingTarget, setEditingTarget] = useState<
    | {
        mode: 'placed';
        sheetId: string;
        instanceId: string;
        title: string;
        svg: string;
        initialTool?: 'box' | 'text';
        initialViewMode?: 'table' | 'vector';
        autoFitTextViewBox?: boolean;
      }
    | {
        mode: 'library';
        blockId: string;
        title: string;
        svg: string;
        initialTool?: 'box' | 'text';
        initialViewMode?: 'table' | 'vector';
      }
    | null
  >(null);

  useEffect(() => {
    void ensureDrawingFontLoaded(fontId, fontItalic);
  }, [fontId, fontItalic]);

  useEffect(() => {
    if (!sheets.some((s) => s.id === activeSheetId) && sheets.length > 0) {
      setActiveSheetId(sheets[0].id);
    }
  }, [sheets, activeSheetId]);

  const filteredBlocks = useMemo(() => {
    if (filterKind === 'all') return blocks;
    return blocks.filter((b) => b.kind === filterKind);
  }, [blocks, filterKind]);

  const dxfPageGroups = useMemo(() => {
    const map = new Map<string, { key: string; pageIndex: number; title: string; blocks: ParsedBlock[] }>();
    for (const blk of filteredBlocks) {
      const pIdx = blk.pageIndex ?? 1;
      const pTitle = blk.pageTitle || `Страница ${pIdx}`;
      const key = `${pIdx}:${pTitle}`;
      let grp = map.get(key);
      if (!grp) {
        grp = { key, pageIndex: pIdx, title: pTitle, blocks: [] };
        map.set(key, grp);
      }
      grp.blocks.push(blk);
    }
    return Array.from(map.values()).sort((a, b) => a.pageIndex - b.pageIndex);
  }, [filteredBlocks]);

  const totalPlacedCount = useMemo(
    () => sheets.reduce((acc, s) => acc + s.blocks.length, 0),
    [sheets],
  );

  const applyCurrentFontToBlocks = useCallback(
    (list: ParsedBlock[], fId: DrawingFontId, fScale: number, fItalic: boolean) =>
      fId === 'dejavu' && Math.abs(fScale - 1) < 1e-4 && !fItalic
        ? list
        : list.map((b) => ({
            ...b,
            svg: applyFontStyleToSvg(b.svg, fId, fScale, fItalic),
          })),
    [],
  );

  const handleChangeFontSettings = useCallback(
    (nextFontId: DrawingFontId, nextScale: number, nextItalic: boolean) => {
      const clampedScale = Number(Math.min(1.5, Math.max(0.7, nextScale)).toFixed(2));
      setFontId(nextFontId);
      setFontScale(clampedScale);
      setFontItalic(nextItalic);
      void ensureDrawingFontLoaded(nextFontId, nextItalic);

      setBlocks((prev) =>
        prev.map((b) => ({
          ...b,
          svg: applyFontStyleToSvg(b.svg, nextFontId, clampedScale, nextItalic),
        })),
      );
      setSheets((prev) =>
        prev.map((sheet) => ({
          ...sheet,
          blocks: sheet.blocks.map((blk) => ({
            ...blk,
            svg: applyFontStyleToSvg(blk.svg, nextFontId, clampedScale, nextItalic),
          })),
        })),
      );
    },
    [],
  );

  const handleUploadDxf = async (file: File) => {
    setIsParsing(true);
    setErrorState(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/parse-dxf', {
        method: 'POST',
        body: formData,
      });
      const parsedRes = await safeReadJsonResponse<ParseDxfResponse & { error?: string; traceback?: string }>(res);
      if (!parsedRes.ok || !parsedRes.data) {
        if (parsedRes.isHtml || res.status === 413 || res.status === 404 || res.status >= 502) {
          const localParsed = await parseDxfInBrowser(file);
          setBlocks(applyCurrentFontToBlocks(localParsed.blocks, fontId, fontScale, fontItalic));
          setParseStats(localParsed.stats);
          setFilterKind('all');
          setCollapsedDxfPages({});
          setSidebarView('dxf');
          return;
        }
        setErrorState({
          message: parsedRes.errorText || 'Не удалось разобрать DXF-файл.',
          traceback: parsedRes.data?.traceback,
        });
        return;
      }
      setBlocks(applyCurrentFontToBlocks(parsedRes.data.blocks, fontId, fontScale, fontItalic));
      setParseStats(parsedRes.data.stats);
      setFilterKind('all');
      setCollapsedDxfPages({});
      setSidebarView('dxf');
    } catch (err) {
      try {
        const localParsed = await parseDxfInBrowser(file);
        setBlocks(applyCurrentFontToBlocks(localParsed.blocks, fontId, fontScale, fontItalic));
        setParseStats(localParsed.stats);
        setFilterKind('all');
        setCollapsedDxfPages({});
        setSidebarView('dxf');
      } catch (localErr) {
        setErrorState({
          message:
            localErr instanceof Error
              ? localErr.message
              : err instanceof Error
                ? err.message
                : 'Сетевая ошибка при загрузке DXF.',
        });
      }
    } finally {
      setIsParsing(false);
    }
  };

  const handleLoadSampleDxf = async () => {
    setIsParsing(true);
    setErrorState(null);
    try {
      const res = await fetch('/api/sample-dxf', { method: 'POST' });
      const parsedRes = await safeReadJsonResponse<ParseDxfResponse & { error?: string; traceback?: string }>(res);
      if (!parsedRes.ok || !parsedRes.data) {
        setErrorState({
          message: parsedRes.errorText || 'Не удалось загрузить пример DXF.',
          traceback: parsedRes.data?.traceback,
        });
        return;
      }
      setBlocks(applyCurrentFontToBlocks(parsedRes.data.blocks, fontId, fontScale, fontItalic));
      setParseStats(parsedRes.data.stats);
      setFilterKind('all');
      setCollapsedDxfPages({});
      setSidebarView('dxf');
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : 'Ошибка сети при загрузке примера DXF.',
      });
    } finally {
      setIsParsing(false);
    }
  };

  const handleAddSheet = (format: SheetFormat) => {
    const newSheet = createEmptySheet(sheets.length + 1, format);
    setSheets((prev) => [...prev, newSheet]);
    setActiveSheetId(newSheet.id);
    setSelectedBlock(null);
  };

  const handleToggleSheetOrientation = (sheetId: string) => {
    setSheets((prev) =>
      prev.map((s) =>
        s.id === sheetId
          ? { ...s, orientation: s.orientation === 'portrait' ? 'landscape' : 'portrait' }
          : s,
      ),
    );
  };

  const handleToggleSheetFormat = (sheetId: string) => {
    setSheets((prev) =>
      prev.map((s) =>
        s.id === sheetId ? { ...s, format: s.format === 'A4' ? 'A3' : 'A4' } : s,
      ),
    );
  };

  const handleDeleteSheet = (sheetId: string) => {
    if (sheets.length <= 1) return;
    setSheets((prev) => prev.filter((s) => s.id !== sheetId));
    if (selectedBlock?.sheetId === sheetId) {
      setSelectedBlock(null);
    }
  };

  const placeLibraryBlockOnSheet = useCallback(
    (sheetId: string, blockId: string, centerXMm?: number, centerYMm?: number) => {
      const source = blocks.find((b) => b.id === blockId);
      if (!source) return;

      let createdInstanceId = '';
      setSheets((prev) =>
        prev.map((sheet) => {
          if (sheet.id !== sheetId) return sheet;
          const { widthMm, heightMm } = getPageDimensionsMm(sheet.format, sheet.orientation);
          const offset = (sheet.blocks.length % 5) * 10;
          const cx = centerXMm ?? Math.min(widthMm - 20, 20 + source.widthMm / 2 + offset);
          const cy = centerYMm ?? Math.min(heightMm - 20, 20 + source.heightMm / 2 + offset);
          const placed = createPlacedBlockFromLibrary(source, cx, cy, widthMm, heightMm);
          createdInstanceId = placed.instanceId;
          return { ...sheet, blocks: [...sheet.blocks, placed] };
        }),
      );

      setActiveSheetId(sheetId);
      if (createdInstanceId) {
        setSelectedBlock({ sheetId, instanceId: createdInstanceId });
      }
    },
    [blocks],
  );

  const placePageBlocksOnSheet = useCallback(
    (sheetId: string, pageBlocks: ParsedBlock[]) => {
      if (pageBlocks.length === 0) return;
      let firstCreatedId = '';
      setSheets((prev) =>
        prev.map((sheet) => {
          if (sheet.id !== sheetId) return sheet;
          const { widthMm, heightMm } = getPageDimensionsMm(sheet.format, sheet.orientation);
          const margin = 10;
          const gap = 8;
          let cursorX = margin;
          let cursorY = margin + (sheet.blocks.length % 3) * 12;
          let rowMaxH = 0;

          const newPlaced: PlacedBlock[] = [];
          for (const source of pageBlocks) {
            const temp = createPlacedBlockFromLibrary(source, widthMm / 2, heightMm / 2, widthMm, heightMm);
            if (cursorX + temp.widthMm > widthMm - margin && cursorX > margin) {
              cursorX = margin;
              cursorY += rowMaxH + gap;
              rowMaxH = 0;
            }
            const placedX = Math.min(cursorX, Math.max(margin, widthMm - temp.widthMm - margin));
            const placedY = Math.min(cursorY, Math.max(margin, heightMm - temp.heightMm - margin));
            const placed: PlacedBlock = {
              ...temp,
              xMm: Number(placedX.toFixed(2)),
              yMm: Number(placedY.toFixed(2)),
            };
            if (!firstCreatedId) firstCreatedId = placed.instanceId;
            newPlaced.push(placed);
            cursorX += placed.widthMm + gap;
            rowMaxH = Math.max(rowMaxH, placed.heightMm);
          }

          return { ...sheet, blocks: [...sheet.blocks, ...newPlaced] };
        }),
      );
      setActiveSheetId(sheetId);
      if (firstCreatedId) {
        setSelectedBlock({ sheetId, instanceId: firstCreatedId });
      }
    },
    [],
  );

  const handleDeletePlacedBlock = useCallback(
    (sheetId: string, instanceId: string) => {
      setSheets((prev) =>
        prev.map((sheet) =>
          sheet.id === sheetId
            ? { ...sheet, blocks: sheet.blocks.filter((b) => b.instanceId !== instanceId) }
            : sheet,
        ),
      );
      if (selectedBlock?.sheetId === sheetId && selectedBlock?.instanceId === instanceId) {
        setSelectedBlock(null);
      }
    },
    [selectedBlock],
  );

  const handleUpdatePlacedBlock = useCallback(
    (
      sheetId: string,
      instanceId: string,
      patch: Partial<Pick<PlacedBlock, 'xMm' | 'yMm' | 'widthMm' | 'heightMm' | 'rotationDeg'>>,
    ) => {
      setSheets((prev) =>
        prev.map((sheet) => {
          if (sheet.id !== sheetId) return sheet;
          return {
            ...sheet,
            blocks: sheet.blocks.map((blk) =>
              blk.instanceId === instanceId ? { ...blk, ...patch } : blk,
            ),
          };
        }),
      );
    },
    [],
  );

  const handleOpenPlacedEditor = useCallback(
    (
      sheetId: string,
      instanceId: string,
      preferredTool?: 'box' | 'text',
      preferredViewMode?: 'table' | 'vector',
    ) => {
      const sheet = sheets.find((s) => s.id === sheetId);
      const blk = sheet?.blocks.find((b) => b.instanceId === instanceId);
      if (!blk) return;
      const isTextOnly = blk.blockId.startsWith('text_');
      const nextViewMode =
        preferredViewMode || (blk.kind === 'Таблица' && !preferredTool ? 'table' : undefined);
      setEditingTarget({
        mode: 'placed',
        sheetId,
        instanceId,
        title: blk.name,
        svg: blk.svg,
        initialTool: preferredTool || (isTextOnly ? 'text' : 'box'),
        initialViewMode: nextViewMode,
        autoFitTextViewBox: isTextOnly,
      });
    },
    [sheets],
  );

  const handleAddTextBlockToSheet = useCallback(() => {
    const targetSheet = sheets.find((s) => s.id === activeSheetId) || sheets[0];
    if (!targetSheet) return;
    const { widthMm, heightMm } = getPageDimensionsMm(targetSheet.format, targetSheet.orientation);
    const preset = getDrawingFontPreset(fontId);
    const baseSize = 4.5;
    const scaledSize = Math.max(1.2, baseSize * fontScale).toFixed(2);
    const blockW = 46;
    const blockH = 12;
    const cx = Number((blockW / 2).toFixed(2));
    const cy = Number((blockH / 2 + 1.5).toFixed(2));
    const safeFamily = preset.cssFamily
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const italicAttr = fontItalic ? ' font-style="italic"' : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${blockW} ${blockH}" width="${blockW}mm" height="${blockH}mm"><text x="${cx}" y="${cy}" font-family="${safeFamily}" font-size="${scaledSize}" data-base-font-size="${baseSize.toFixed(2)}"${italicAttr} fill="#111827" text-anchor="middle" data-layer="Текст">Надпись</text></svg>`;

    const offset = (targetSheet.blocks.length % 5) * 8;
    const xMm = Number(Math.max(10, Math.min(widthMm - blockW - 10, 20 + offset)).toFixed(2));
    const yMm = Number(Math.max(10, Math.min(heightMm - blockH - 10, 20 + offset)).toFixed(2));
    const instanceId = `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    const placed: PlacedBlock = {
      instanceId,
      blockId: `text_${Date.now().toString(36)}`,
      name: 'Текст: Надпись',
      kind: 'Эскиз',
      svg,
      originalWidthMm: blockW,
      originalHeightMm: blockH,
      xMm,
      yMm,
      widthMm: blockW,
      heightMm: blockH,
      rotationDeg: 0,
    };

    setSheets((prev) =>
      prev.map((s) => (s.id === targetSheet.id ? { ...s, blocks: [...s.blocks, placed] } : s)),
    );
    setActiveSheetId(targetSheet.id);
    setSelectedBlock({ sheetId: targetSheet.id, instanceId });
    setEditingTarget({
      mode: 'placed',
      sheetId: targetSheet.id,
      instanceId,
      title: placed.name,
      svg,
      initialTool: 'text',
      autoFitTextViewBox: true,
    });
  }, [sheets, activeSheetId, fontId, fontScale, fontItalic]);

  const handleSaveEditedBlock = useCallback(
    (nextSvg: string, dimensionsMm?: { widthMm: number; heightMm: number }) => {
      if (!editingTarget) return;
      if (editingTarget.mode === 'placed') {
        const textMatch = nextSvg.match(/<text\b[^>]*>([^<]*)<\/text>/i);
        const firstLabel = textMatch?.[1]
          ?.replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .trim();

        setSheets((prev) =>
          prev.map((sheet) =>
            sheet.id === editingTarget.sheetId
              ? {
                  ...sheet,
                  blocks: sheet.blocks.map((blk) => {
                    if (blk.instanceId !== editingTarget.instanceId) return blk;
                    const isTextBlock = blk.blockId.startsWith('text_');
                    let nextW = blk.widthMm;
                    let nextH = blk.heightMm;
                    let nextOrigW = blk.originalWidthMm;
                    let nextOrigH = blk.originalHeightMm;

                    if (dimensionsMm) {
                      if (isTextBlock) {
                        nextW = dimensionsMm.widthMm;
                        nextH = dimensionsMm.heightMm;
                      } else {
                        const scaleX = blk.originalWidthMm > 0 ? blk.widthMm / blk.originalWidthMm : 1;
                        const scaleY = blk.originalHeightMm > 0 ? blk.heightMm / blk.originalHeightMm : 1;
                        nextW = Number((dimensionsMm.widthMm * scaleX).toFixed(2));
                        nextH = Number((dimensionsMm.heightMm * scaleY).toFixed(2));
                      }
                      nextOrigW = dimensionsMm.widthMm;
                      nextOrigH = dimensionsMm.heightMm;
                    }

                    return {
                      ...blk,
                      svg: nextSvg,
                      name:
                        isTextBlock && firstLabel
                          ? `Текст: ${firstLabel.slice(0, 32)}`
                          : blk.name,
                      widthMm: nextW,
                      heightMm: nextH,
                      originalWidthMm: nextOrigW,
                      originalHeightMm: nextOrigH,
                    };
                  }),
                }
              : sheet,
          ),
        );
      } else {
        setBlocks((prev) =>
          prev.map((blk) =>
            blk.id === editingTarget.blockId
              ? {
                  ...blk,
                  svg: nextSvg,
                  widthMm: dimensionsMm ? dimensionsMm.widthMm : blk.widthMm,
                  heightMm: dimensionsMm ? dimensionsMm.heightMm : blk.heightMm,
                }
              : blk,
          ),
        );
        setSheets((prev) =>
          prev.map((sheet) => ({
            ...sheet,
            blocks: sheet.blocks.map((blk) => {
              if (blk.blockId !== editingTarget.blockId || blk.svg !== editingTarget.svg) {
                return blk;
              }
              if (!dimensionsMm) return { ...blk, svg: nextSvg };
              const scaleX = blk.originalWidthMm > 0 ? blk.widthMm / blk.originalWidthMm : 1;
              const scaleY = blk.originalHeightMm > 0 ? blk.heightMm / blk.originalHeightMm : 1;
              return {
                ...blk,
                svg: nextSvg,
                widthMm: Number((dimensionsMm.widthMm * scaleX).toFixed(2)),
                heightMm: Number((dimensionsMm.heightMm * scaleY).toFixed(2)),
                originalWidthMm: dimensionsMm.widthMm,
                originalHeightMm: dimensionsMm.heightMm,
              };
            }),
          })),
        );
      }
      setEditingTarget(null);
    },
    [editingTarget],
  );

  // Hotkeys: Delete / Backspace, Ctrl+C, Ctrl+V, Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingTarget) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        setSelectedBlock(null);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBlock) {
        e.preventDefault();
        setSheets((prev) =>
          prev.map((sheet) =>
            sheet.id === selectedBlock.sheetId
              ? {
                  ...sheet,
                  blocks: sheet.blocks.filter((b) => b.instanceId !== selectedBlock.instanceId),
                }
              : sheet,
          ),
        );
        setSelectedBlock(null);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC' && selectedBlock) {
        const sheet = sheets.find((s) => s.id === selectedBlock.sheetId);
        const found = sheet?.blocks.find((b) => b.instanceId === selectedBlock.instanceId);
        if (found) {
          setClipboardBlock(found);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV' && clipboardBlock) {
        e.preventDefault();
        const targetSheet = sheets.find((s) => s.id === activeSheetId) || sheets[0];
        if (!targetSheet) return;
        const { widthMm, heightMm } = getPageDimensionsMm(
          targetSheet.format,
          targetSheet.orientation,
        );
        const pasted: PlacedBlock = {
          ...clipboardBlock,
          instanceId: `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          xMm: Math.min(Math.max(5, clipboardBlock.xMm + 8), Math.max(5, widthMm - clipboardBlock.widthMm - 5)),
          yMm: Math.min(Math.max(5, clipboardBlock.yMm + 8), Math.max(5, heightMm - clipboardBlock.heightMm - 5)),
        };
        setSheets((prev) =>
          prev.map((s) =>
            s.id === targetSheet.id ? { ...s, blocks: [...s.blocks, pasted] } : s,
          ),
        );
        setSelectedBlock({ sheetId: targetSheet.id, instanceId: pasted.instanceId });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBlock, clipboardBlock, sheets, activeSheetId, editingTarget]);

  const handleExportPdf = async () => {
    setIsExporting(true);
    setErrorState(null);
    try {
      const payload = {
        projectName: parseStats?.filename?.replace(/\.dxf$/i, '') || 'Сборочные_чертежи',
        fontId,
        fontItalic,
        pages: sheets.map((s) => ({
          id: s.id,
          format: s.format,
          orientation: s.orientation,
          blocks: s.blocks.map((b) => ({
            svg: b.svg,
            xMm: b.xMm,
            yMm: b.yMm,
            widthMm: b.widthMm,
            heightMm: b.heightMm,
            rotationDeg: b.rotationDeg,
          })),
        })),
      };

      const res = await fetch('/api/export-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const parsedErr = await safeReadJsonResponse<{ error?: string; traceback?: string }>(res);
        setErrorState({
          message: parsedErr.errorText || 'Не удалось собрать векторный PDF.',
          traceback: parsedErr.data?.traceback,
        });
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${payload.projectName}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : 'Сетевая ошибка при экспорте PDF.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-slate-100 text-slate-900">
      {/* Top Bar: 3-zone contract */}
      <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8 shrink-0">
        <a
          href="/"
          onClick={(e) => e.preventDefault()}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          Базис-Компоновщик
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={handleLoadSampleDxf}
            disabled={isParsing}
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            Загрузить пример Базиса
          </button>
          <a
            href="/api/sample-dxf-file"
            download="sample_bazis_shk1600.dxf"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            Скачать тестовый .dxf
          </a>
          <a
            href="/api/download-python-bundle"
            download="bazis-dxf-pdf-python-mvp.zip"
            className="inline-flex items-center gap-1.5 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            <FileCode2 className="w-4 h-4 text-slate-500" />
            <span>Скачать Python (FastAPI)</span>
          </a>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={isExporting || sheets.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <FileDown className="w-4 h-4" />
            <span>{isExporting ? 'Сборка PDF...' : 'Запечь в PDF'}</span>
          </button>
        </div>
      </header>

      {/* Main Split Workbench */}
      <div className="flex-1 flex min-h-0">
        {/* Left Sidebar: Block Warehouse & Sheet Tree */}
        <aside className="w-[340px] bg-white border-r border-slate-200 flex flex-col shrink-0">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">Склад блоков</h2>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isParsing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{isParsing ? 'Нарезка...' : 'Загрузить .dxf'}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".dxf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadDxf(f);
                  e.target.value = '';
                }}
              />
            </div>

            {/* Primary Sidebar Mode Switcher: DXF Pages vs Album Sheets */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setSidebarView('dxf')}
                className={`px-2 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarView === 'dxf'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Страницы DXF ({blocks.length})
              </button>
              <button
                type="button"
                onClick={() => setSidebarView('sheets')}
                className={`px-2 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarView === 'sheets'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                На листах ({totalPlacedCount})
              </button>
            </div>

            {sidebarView === 'dxf' && (
              <>
                {parseStats && (
                  <div className="text-xs text-slate-500 font-mono tabular-nums space-y-1">
                    <div className="truncate text-slate-700 font-sans font-medium" title={parseStats.filename}>
                      {parseStats.filename}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>{parseStats.clustersCount} блоков</span>
                      <span aria-hidden="true">·</span>
                      <span>{parseStats.sketchesCount} эскизов</span>
                      <span aria-hidden="true">·</span>
                      <span>{parseStats.tablesCount} таблиц</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-400">
                      <span>{parseStats.detectedEncoding}</span>
                      <span aria-hidden="true">·</span>
                      <span>отсеяно рамок: {parseStats.filteredFrames}</span>
                    </div>
                  </div>
                )}

                {/* Segmented Filter Tabs */}
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-md">
                  {(
                    [
                      { id: 'all', label: `Все (${blocks.length})` },
                      {
                        id: 'Эскиз',
                        label: `Эскизы (${blocks.filter((b) => b.kind === 'Эскиз').length})`,
                      },
                      {
                        id: 'Таблица',
                        label: `Таблицы (${blocks.filter((b) => b.kind === 'Таблица').length})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterKind(tab.id)}
                      className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                        filterKind === tab.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Error Diagnostics Panel */}
          {errorState && (
            <div className="m-3 p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-900 space-y-1.5">
              <div className="font-semibold">Ошибка обработки</div>
              <div>{errorState.message}</div>
              {errorState.traceback && (
                <pre className="text-[11px] font-mono bg-white/80 border border-red-100 p-2 rounded overflow-auto max-h-32 whitespace-pre-wrap">
                  {errorState.traceback}
                </pre>
              )}
            </div>
          )}

          {/* Sidebar Body */}
          {sidebarView === 'dxf' ? (
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {isParsing ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((item) => (
                    <div
                      key={item}
                      className="h-36 rounded-md border border-slate-200 bg-slate-50 animate-pulse"
                    />
                  ))}
                </div>
              ) : filteredBlocks.length === 0 ? (
                <div className="p-4 text-center space-y-3 border border-dashed border-slate-300 rounded-md bg-slate-50/70">
                  <Layers className="w-7 h-7 text-slate-400 mx-auto" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-800">
                      {blocks.length === 0
                        ? 'Загрузите DXF из Базис-Мебельщика'
                        : 'Нет блоков в выбранной категории'}
                    </p>
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Сервер исправит кодировку cp1251, удалит внешние рамки и нарежет чертеж на отдельные эскизы и таблицы.
                    </p>
                  </div>
                  {blocks.length === 0 && (
                    <div className="flex flex-col gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
                      >
                        Выбрать .dxf файл
                      </button>
                      <button
                        type="button"
                        onClick={handleLoadSampleDxf}
                        className="w-full px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
                      >
                        Открыть демонстрационный DXF
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Expand / Collapse All DXF Pages Bar */}
                  <div className="flex items-center justify-between px-1 pb-0.5 text-[11px] text-slate-500">
                    <span className="font-mono tabular-nums">
                      Страниц DXF: {dxfPageGroups.length}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCollapsedDxfPages({})}
                        className="text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Развернуть все
                      </button>
                      <span aria-hidden="true" className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => {
                          const allCollapsed: Record<string, boolean> = {};
                          dxfPageGroups.forEach((g) => {
                            allCollapsed[g.key] = true;
                          });
                          setCollapsedDxfPages(allCollapsed);
                        }}
                        className="text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Свернуть все
                      </button>
                    </div>
                  </div>

                  {dxfPageGroups.map((group) => {
                    const isCollapsed = Boolean(collapsedDxfPages[group.key]);
                    const targetSheetId = activeSheetId || sheets[0]?.id;

                    return (
                      <div
                        key={group.key}
                        className="border border-slate-200 rounded-md bg-slate-50/50 overflow-hidden"
                      >
                        {/* Collapsible DXF Page Header */}
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() =>
                            setCollapsedDxfPages((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setCollapsedDxfPages((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key],
                              }));
                            }
                          }}
                          className="flex items-center justify-between gap-2 px-2.5 py-2 bg-slate-100/80 hover:bg-slate-100 transition-colors cursor-pointer select-none"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isCollapsed ? (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            )}
                            <span className="text-xs font-semibold text-slate-800 truncate">
                              {group.title}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                              ({group.blocks.length})
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (targetSheetId) {
                                placePageBlocksOnSheet(targetSheetId, group.blocks);
                              }
                            }}
                            title="Добавить все блоки этой страницы на активный лист"
                            className="px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50 bg-white border border-slate-200 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            + Всю стр.
                          </button>
                        </div>

                        {/* Collapsible Group Contents */}
                        {!isCollapsed && (
                          <div className="p-2 space-y-2.5 bg-white border-t border-slate-200">
                            {group.blocks.map((block) => (
                              <div
                                key={block.id}
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.setData('application/x-dxf-block-id', block.id);
                                  e.dataTransfer.setData('text/plain', block.id);
                                  e.dataTransfer.effectAllowed = 'copy';
                                }}
                                onClick={() =>
                                  placeLibraryBlockOnSheet(targetSheetId, block.id)
                                }
                                className="group border border-slate-200 hover:border-blue-600 rounded-md p-2.5 bg-white transition-colors cursor-grab active:cursor-grabbing"
                              >
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <span className="text-xs font-semibold text-slate-900 truncate">
                                    {block.name}
                                  </span>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setEditingTarget({
                                          mode: 'library',
                                          blockId: block.id,
                                          title: block.name,
                                          svg: block.svg,
                                          initialViewMode: block.kind === 'Таблица' ? 'table' : undefined,
                                        });
                                      }}
                                      title="Затереть размеры или элементы блока"
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors whitespace-nowrap cursor-pointer"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      <span className="hidden group-hover:inline">Править</span>
                                    </button>
                                    <span className="text-[11px] font-medium text-blue-700 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                                      + На лист
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono tabular-nums mb-2">
                                  <span className="font-sans font-medium text-slate-700">{block.kind}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {block.widthMm} × {block.heightMm} мм
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{block.primitiveCount} эл.</span>
                                </div>

                                <div
                                  className="h-28 w-full bg-slate-50 border border-slate-100 rounded flex items-center justify-center p-2 overflow-hidden [&>svg]:max-w-full [&>svg]:max-h-full [&>svg]:w-auto [&>svg]:h-auto"
                                  dangerouslySetInnerHTML={{ __html: block.svg }}
                                />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {/* Expand / Collapse All Sheets Bar */}
              <div className="flex items-center justify-between px-1 pb-0.5 text-[11px] text-slate-500">
                <span className="font-mono tabular-nums">
                  Листов: {sheets.length} · Блоков: {totalPlacedCount}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCollapsedSheets({})}
                    className="text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Развернуть все
                  </button>
                  <span aria-hidden="true" className="text-slate-300">|</span>
                  <button
                    type="button"
                    onClick={() => {
                      const allCollapsed: Record<string, boolean> = {};
                      sheets.forEach((s) => {
                        allCollapsed[s.id] = true;
                      });
                      setCollapsedSheets(allCollapsed);
                    }}
                    className="text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Свернуть все
                  </button>
                </div>
              </div>

              {sheets.map((sheet, idx) => {
                const isCollapsed = Boolean(collapsedSheets[sheet.id]);
                const isSheetActive = sheet.id === activeSheetId;

                return (
                  <div
                    key={sheet.id}
                    className={`border rounded-md overflow-hidden transition-colors ${
                      isSheetActive ? 'border-blue-500 bg-blue-50/20' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setCollapsedSheets((prev) => ({
                          ...prev,
                          [sheet.id]: !prev[sheet.id],
                        }));
                        setActiveSheetId(sheet.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setCollapsedSheets((prev) => ({
                            ...prev,
                            [sheet.id]: !prev[sheet.id],
                          }));
                          setActiveSheetId(sheet.id);
                        }
                      }}
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 cursor-pointer select-none transition-colors ${
                        isSheetActive
                          ? 'bg-blue-50/80 hover:bg-blue-50'
                          : 'bg-slate-100/80 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        )}
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          Лист {idx + 1}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 shrink-0">
                          {sheet.format}
                        </span>
                      </div>

                      <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                        {sheet.blocks.length} бл.
                      </span>
                    </div>

                    {!isCollapsed && (
                      <div className="p-2 space-y-1.5 bg-white border-t border-slate-200">
                        {sheet.blocks.length === 0 ? (
                          <p className="text-[11px] text-slate-400 px-1.5 py-2 text-center">
                            Лист пуст — добавьте блоки из вкладки «Страницы DXF»
                          </p>
                        ) : (
                          sheet.blocks.map((blk) => {
                            const isSelected =
                              selectedBlock?.sheetId === sheet.id &&
                              selectedBlock?.instanceId === blk.instanceId;
                            return (
                              <div
                                key={blk.instanceId}
                                onClick={() => {
                                  setActiveSheetId(sheet.id);
                                  setSelectedBlock({
                                    sheetId: sheet.id,
                                    instanceId: blk.instanceId,
                                  });
                                  sheetRefs.current[sheet.id]?.scrollIntoView({
                                    behavior: 'smooth',
                                    block: 'center',
                                  });
                                }}
                                className={`flex items-center gap-2 p-1.5 rounded border transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'border-blue-600 bg-blue-50/60'
                                    : 'border-slate-200 hover:border-slate-300 bg-white'
                                }`}
                              >
                                <div
                                  className="w-11 h-9 bg-slate-50 border border-slate-100 rounded shrink-0 flex items-center justify-center p-0.5 overflow-hidden [&>svg]:max-w-full [&>svg]:max-h-full [&>svg]:w-auto [&>svg]:h-auto"
                                  dangerouslySetInnerHTML={{ __html: blk.svg }}
                                />
                                <div className="flex-1 min-w-0">
                                  <div className="text-xs font-medium text-slate-900 truncate">
                                    {blk.name}
                                  </div>
                                  <div className="text-[11px] font-mono tabular-nums text-slate-500">
                                    {Math.round(blk.widthMm)} × {Math.round(blk.heightMm)} мм
                                  </div>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenPlacedEditor(sheet.id, blk.instanceId);
                                    }}
                                    title="Затереть / править блок"
                                    className="p-1 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded transition-colors cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeletePlacedBlock(sheet.id, blk.instanceId);
                                    }}
                                    title="Удалить с листа"
                                    className="p-1 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Right Workspace: Sheet Album */}
        <main className="flex-1 flex flex-col min-w-0">
          {/* Workspace Sub-toolbar */}
          <div className="min-h-12 py-1.5 bg-white border-b border-slate-200 px-5 flex items-center justify-between gap-3 flex-wrap shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleAddSheet('A4')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span>+ Лист A4</span>
              </button>
              <button
                type="button"
                onClick={() => handleAddSheet('A3')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span>+ Лист A3</span>
              </button>
              <button
                type="button"
                onClick={handleAddTextBlockToSheet}
                title="Добавить текстовую надпись прямо на активный лист"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Type className="w-3.5 h-3.5" />
                <span>+ Текст</span>
              </button>

              <span className="hidden lg:inline text-xs text-slate-400 pl-2 font-mono tabular-nums">
                Листов: {sheets.length} · Блоков на листах: {totalPlacedCount}
              </span>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-300 rounded-md px-2 py-1 shrink-0">
                <Type className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <select
                  aria-label="Шрифт чертежей"
                  value={fontId}
                  onChange={(e) =>
                    handleChangeFontSettings(e.target.value as DrawingFontId, fontScale, fontItalic)
                  }
                  className="bg-transparent text-xs font-medium text-slate-800 focus:outline-none cursor-pointer pr-1"
                >
                  {DRAWING_FONT_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.shortLabel}
                    </option>
                  ))}
                </select>
                <span aria-hidden="true" className="text-slate-300">|</span>
                <button
                  type="button"
                  aria-pressed={fontItalic}
                  onClick={() => handleChangeFontSettings(fontId, fontScale, !fontItalic)}
                  title="Курсив (наклонный чертёжный шрифт)"
                  className={`p-1 rounded transition-colors cursor-pointer ${
                    fontItalic
                      ? 'bg-blue-100 text-blue-800'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
                  }`}
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <span aria-hidden="true" className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => handleChangeFontSettings(fontId, fontScale - 0.1, fontItalic)}
                  disabled={fontScale <= 0.7}
                  title="Уменьшить шрифт"
                  className="px-1 text-xs font-mono text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
                >
                  −
                </button>
                <span className="text-[11px] font-mono tabular-nums text-slate-700 w-9 text-center">
                  {Math.round(fontScale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => handleChangeFontSettings(fontId, fontScale + 0.1, fontItalic)}
                  disabled={fontScale >= 1.5}
                  title="Увеличить шрифт"
                  className="px-1 text-xs font-mono text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
                >
                  +
                </button>
              </div>

              {selectedBlock && (() => {
                const selSheet = sheets.find((s) => s.id === selectedBlock.sheetId);
                const selBlk = selSheet?.blocks.find((b) => b.instanceId === selectedBlock.instanceId);
                const isTable = selBlk?.kind === 'Таблица';
                return (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {isTable ? (
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenPlacedEditor(
                            selectedBlock.sheetId,
                            selectedBlock.instanceId,
                            'box',
                            'table',
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Table2 className="w-3.5 h-3.5" />
                        <span>Редактировать таблицу</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          handleOpenPlacedEditor(
                            selectedBlock.sheetId,
                            selectedBlock.instanceId,
                            'text',
                            'vector',
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Type className="w-3.5 h-3.5" />
                        <span>Править текст</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        handleOpenPlacedEditor(
                          selectedBlock.sheetId,
                          selectedBlock.instanceId,
                          'box',
                          'vector',
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Править блок</span>
                    </button>
                  </div>
                );
              })()}

              <span className="hidden 2xl:inline text-xs text-slate-500 whitespace-nowrap">
                2×клик — правка · Del — удалить · Ctrl+C / V
              </span>

              <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md text-xs font-mono tabular-nums">
                {[
                  { label: '1.75px/мм', val: 1.75 },
                  { label: '2.5px/мм', val: 2.5 },
                  { label: '3.0px/мм', val: 3.0 },
                ].map((opt) => (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => setPxPerMm(opt.val)}
                    className={`px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                      pxPerMm === opt.val
                        ? 'bg-white text-slate-900 font-semibold shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Drafting Mat with Konva Sheets */}
          <div className="flex-1 overflow-auto drafting-mat p-8">
            <div className="flex flex-col items-center gap-10 pb-16">
              {sheets.map((sheet, index) => {
                const { widthMm, heightMm } = getPageDimensionsMm(
                  sheet.format,
                  sheet.orientation,
                );
                const isActive = sheet.id === activeSheetId;

                return (
                  <section
                    key={sheet.id}
                    ref={(el) => {
                      sheetRefs.current[sheet.id] = el;
                    }}
                    onClick={() => setActiveSheetId(sheet.id)}
                    className="flex flex-col gap-2.5"
                  >
                    {/* Per-Sheet Mini Toolbar */}
                    <div
                      className={`flex items-center justify-between gap-4 px-3.5 py-2 bg-white border rounded-md transition-colors ${
                        isActive ? 'border-blue-600' : 'border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-xs text-slate-700 font-mono tabular-nums">
                        <span className="font-sans font-semibold text-slate-900">
                          Лист {index + 1}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{sheet.format}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">
                          {sheet.orientation === 'portrait' ? 'Книжная' : 'Альбомная'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {widthMm} × {heightMm} мм
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSheetOrientation(sheet.id);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          <span>Повернуть лист</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSheetFormat(sheet.id);
                          }}
                          className="px-2.5 py-1 text-xs font-medium font-mono text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded transition-colors whitespace-nowrap cursor-pointer"
                        >
                          {sheet.format === 'A4' ? 'A4 → A3' : 'A3 → A4'}
                        </button>

                        <button
                          type="button"
                          disabled={sheets.length <= 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteSheet(sheet.id);
                          }}
                          title="Удалить лист"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 border border-slate-200 rounded transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Konva Stage Paper Sheet */}
                    <KonvaSheetCanvas
                      sheet={sheet}
                      pxPerMm={pxPerMm}
                      widthMm={widthMm}
                      heightMm={heightMm}
                      isActive={isActive}
                      fontId={fontId}
                      fontItalic={fontItalic}
                      selectedInstanceId={
                        selectedBlock?.sheetId === sheet.id ? selectedBlock.instanceId : null
                      }
                      onActivateSheet={setActiveSheetId}
                      onSelectBlock={(sId, instId) =>
                        setSelectedBlock(instId ? { sheetId: sId, instanceId: instId } : null)
                      }
                      onEditPlacedBlock={handleOpenPlacedEditor}
                      onDropLibraryBlock={(sId, bId, xMm, yMm) =>
                        placeLibraryBlockOnSheet(sId, bId, xMm, yMm)
                      }
                      onUpdatePlacedBlock={handleUpdatePlacedBlock}
                    />
                  </section>
                );
              })}
            </div>
          </div>
        </main>
      </div>

      {editingTarget && (
        <BlockEditorModal
          title={editingTarget.title}
          initialSvg={editingTarget.svg}
          initialTool={editingTarget.initialTool}
          initialViewMode={editingTarget.initialViewMode}
          autoFitTextViewBox={
            editingTarget.mode === 'placed' ? editingTarget.autoFitTextViewBox : false
          }
          defaultFontFamily={getDrawingFontPreset(fontId).cssFamily}
          defaultFontItalic={fontItalic}
          onClose={() => setEditingTarget(null)}
          onSave={handleSaveEditedBlock}
        />
      )}
    </div>
  );
}
