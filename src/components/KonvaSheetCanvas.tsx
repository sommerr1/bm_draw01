import React, { useEffect, useRef } from 'react';
import Konva from 'konva';
import type { DrawingFontId } from '../../shared/drawingFonts';
import type { ParsedBlock, PlacedBlock, SheetPage } from '../types/drawing';
import { injectFontFaceForSvgBlob } from '../utils/fontLoader';

interface KonvaSheetCanvasProps {
  sheet: SheetPage;
  pxPerMm: number;
  widthMm: number;
  heightMm: number;
  isActive: boolean;
  fontId: DrawingFontId;
  fontItalic: boolean;
  selectedInstanceId: string | null;
  onActivateSheet: (sheetId: string) => void;
  onSelectBlock: (sheetId: string, instanceId: string | null) => void;
  onEditPlacedBlock: (sheetId: string, instanceId: string) => void;
  onDropLibraryBlock: (sheetId: string, blockId: string, xMm: number, yMm: number) => void;
  onUpdatePlacedBlock: (
    sheetId: string,
    instanceId: string,
    patch: Partial<Pick<PlacedBlock, 'xMm' | 'yMm' | 'widthMm' | 'heightMm' | 'rotationDeg'>>,
  ) => void;
}

const imageCache = new Map<string, Promise<HTMLImageElement>>();

function loadSvgImage(
  svg: string,
  fontId: DrawingFontId,
  fontItalic: boolean,
): Promise<HTMLImageElement> {
  const cacheKey = `${fontId}:${fontItalic ? 'i' : 'n'}::${svg}`;
  const cached = imageCache.get(cacheKey);
  if (cached) return cached;

  const promise = (async () => {
    const svgWithFont = await injectFontFaceForSvgBlob(svg, fontId, fontItalic);
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const blob = new Blob([svgWithFont], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        imageCache.delete(cacheKey);
        reject(err);
      };
      img.src = url;
    });
  })();

  imageCache.set(cacheKey, promise);
  return promise;
}

export const KonvaSheetCanvas: React.FC<KonvaSheetCanvasProps> = ({
  sheet,
  pxPerMm,
  widthMm,
  heightMm,
  isActive,
  fontId,
  fontItalic,
  selectedInstanceId,
  onActivateSheet,
  onSelectBlock,
  onEditPlacedBlock,
  onDropLibraryBlock,
  onUpdatePlacedBlock,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const blocksLayerRef = useRef<Konva.Layer | null>(null);
  const guideLayerRef = useRef<Konva.Layer | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);

  // Keep latest callbacks in refs to avoid tearing down the Konva Stage
  const callbacksRef = useRef({
    onActivateSheet,
    onSelectBlock,
    onEditPlacedBlock,
    onUpdatePlacedBlock,
  });
  callbacksRef.current = {
    onActivateSheet,
    onSelectBlock,
    onEditPlacedBlock,
    onUpdatePlacedBlock,
  };

  const stageW = Math.round(widthMm * pxPerMm);
  const stageH = Math.round(heightMm * pxPerMm);

  // Initialize Konva Stage once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const stage = new Konva.Stage({
      container: el,
      width: stageW,
      height: stageH,
    });

    const guideLayer = new Konva.Layer({ listening: false });
    const blocksLayer = new Konva.Layer();
    const transformer = new Konva.Transformer({
      keepRatio: true,
      enabledAnchors: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
      rotateEnabled: true,
      anchorSize: 8,
      anchorCornerRadius: 2,
      anchorStroke: '#1D4ED8',
      anchorFill: '#FFFFFF',
      borderStroke: '#1D4ED8',
      borderDash: [4, 3],
      boundBoxFunc: (oldBox, newBox) => {
        if (newBox.width < 18 || newBox.height < 18) {
          return oldBox;
        }
        return newBox;
      },
    });

    blocksLayer.add(transformer);
    stage.add(guideLayer);
    stage.add(blocksLayer);

    stage.on('mousedown touchstart', (e) => {
      callbacksRef.current.onActivateSheet(sheet.id);
      if (e.target === stage) {
        callbacksRef.current.onSelectBlock(sheet.id, null);
      }
    });

    stageRef.current = stage;
    guideLayerRef.current = guideLayer;
    blocksLayerRef.current = blocksLayer;
    transformerRef.current = transformer;

    return () => {
      stage.destroy();
      stageRef.current = null;
      guideLayerRef.current = null;
      blocksLayerRef.current = null;
      transformerRef.current = null;
    };
  }, [sheet.id]);

  // Update stage size and subtle 10mm margin guide when format/orientation/scale changes
  useEffect(() => {
    const stage = stageRef.current;
    const guideLayer = guideLayerRef.current;
    if (!stage || !guideLayer) return;

    stage.width(stageW);
    stage.height(stageH);

    guideLayer.destroyChildren();
    const marginPx = 10 * pxPerMm;
    if (stageW > marginPx * 2 && stageH > marginPx * 2) {
      const marginRect = new Konva.Rect({
        x: marginPx,
        y: marginPx,
        width: stageW - marginPx * 2,
        height: stageH - marginPx * 2,
        stroke: '#E2E8F0',
        strokeWidth: 1,
        dash: [5, 5],
        listening: false,
      });
      guideLayer.add(marginRect);
    }
    guideLayer.batchDraw();
  }, [stageW, stageH, pxPerMm]);

  // Synchronize placed blocks & transformer selection
  useEffect(() => {
    const layer = blocksLayerRef.current;
    const transformer = transformerRef.current;
    if (!layer || !transformer) return;

    let cancelled = false;

    const syncNodes = async () => {
      const existingNodes = new Map<string, Konva.Image>();
      layer.find('.placed-block').forEach((node) => {
        const id = node.id();
        if (id) existingNodes.set(id, node as Konva.Image);
      });

      const activeIds = new Set(sheet.blocks.map((b) => b.instanceId));
      for (const [id, node] of existingNodes.entries()) {
        if (!activeIds.has(id)) {
          node.destroy();
        }
      }

      for (const blk of sheet.blocks) {
        const svgCacheKey = `${fontId}:${fontItalic ? 'i' : 'n'}::${blk.svg}`;
        let node = existingNodes.get(blk.instanceId);
        if (!node) {
          const img = await loadSvgImage(blk.svg, fontId, fontItalic);
          if (cancelled) return;

          node = new Konva.Image({
            id: blk.instanceId,
            name: 'placed-block',
            image: img,
            x: blk.xMm * pxPerMm,
            y: blk.yMm * pxPerMm,
            width: blk.widthMm * pxPerMm,
            height: blk.heightMm * pxPerMm,
            rotation: blk.rotationDeg,
            draggable: true,
          });
          node.setAttr('lastSvg', svgCacheKey);

          node.on('mousedown touchstart', (e) => {
            e.cancelBubble = true;
            callbacksRef.current.onActivateSheet(sheet.id);
            callbacksRef.current.onSelectBlock(sheet.id, blk.instanceId);
          });

          node.on('dblclick dbltap', (e) => {
            e.cancelBubble = true;
            callbacksRef.current.onActivateSheet(sheet.id);
            callbacksRef.current.onSelectBlock(sheet.id, blk.instanceId);
            callbacksRef.current.onEditPlacedBlock(sheet.id, blk.instanceId);
          });

          node.on('dragend', () => {
            if (!node) return;
            callbacksRef.current.onUpdatePlacedBlock(sheet.id, blk.instanceId, {
              xMm: Number((node.x() / pxPerMm).toFixed(2)),
              yMm: Number((node.y() / pxPerMm).toFixed(2)),
            });
          });

          node.on('transformend', () => {
            if (!node) return;
            const scaleX = node.scaleX();
            const scaleY = node.scaleY();
            const nextW = Math.max(10, (node.width() * scaleX) / pxPerMm);
            const nextH = Math.max(10, (node.height() * scaleY) / pxPerMm);
            node.scaleX(1);
            node.scaleY(1);
            node.width(nextW * pxPerMm);
            node.height(nextH * pxPerMm);

            callbacksRef.current.onUpdatePlacedBlock(sheet.id, blk.instanceId, {
              xMm: Number((node.x() / pxPerMm).toFixed(2)),
              yMm: Number((node.y() / pxPerMm).toFixed(2)),
              widthMm: Number(nextW.toFixed(2)),
              heightMm: Number(nextH.toFixed(2)),
              rotationDeg: Number(node.rotation().toFixed(2)),
            });
          });

          layer.add(node);
        } else {
          if (node.getAttr('lastSvg') !== svgCacheKey) {
            const img = await loadSvgImage(blk.svg, fontId, fontItalic);
            if (cancelled) return;
            node.image(img);
            node.setAttr('lastSvg', svgCacheKey);
          }
          node.x(blk.xMm * pxPerMm);
          node.y(blk.yMm * pxPerMm);
          node.width(blk.widthMm * pxPerMm);
          node.height(blk.heightMm * pxPerMm);
          node.rotation(blk.rotationDeg);
          node.scaleX(1);
          node.scaleY(1);
        }
      }

      transformer.moveToTop();
      if (selectedInstanceId && isActive) {
        const selected = layer.findOne(`#${selectedInstanceId}`);
        if (selected) {
          transformer.nodes([selected]);
        } else {
          transformer.nodes([]);
        }
      } else {
        transformer.nodes([]);
      }

      layer.batchDraw();
    };

    void syncNodes();

    return () => {
      cancelled = true;
    };
  }, [sheet.blocks, sheet.id, pxPerMm, selectedInstanceId, isActive, fontId, fontItalic]);

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const blockId = e.dataTransfer.getData('application/x-dxf-block-id') || e.dataTransfer.getData('text/plain');
    if (!blockId || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xMm = Math.max(0, (e.clientX - rect.left) / pxPerMm);
    const yMm = Math.max(0, (e.clientY - rect.top) / pxPerMm);
    onActivateSheet(sheet.id);
    onDropLibraryBlock(sheet.id, blockId, xMm, yMm);
  };

  return (
    <div
      ref={containerRef}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      style={{ width: stageW, height: stageH }}
      className={`relative bg-white transition-shadow duration-150 ${
        isActive
          ? 'ring-2 ring-blue-600 shadow-lg'
          : 'ring-1 ring-slate-300 shadow-md hover:ring-slate-400'
      }`}
    />
  );
};

export function createPlacedBlockFromLibrary(
  block: ParsedBlock,
  centerXMm: number,
  centerYMm: number,
  sheetW: number,
  sheetH: number,
): PlacedBlock {
  // Fit cleanly inside sheet if block exceeds page margins slightly
  let w = block.widthMm;
  let h = block.heightMm;
  const maxFitW = sheetW - 20;
  const maxFitH = sheetH - 20;
  if (w > maxFitW || h > maxFitH) {
    const ratio = Math.min(maxFitW / w, maxFitH / h);
    w = Number((w * ratio).toFixed(2));
    h = Number((h * ratio).toFixed(2));
  }

  const clampedX = Math.max(5, Math.min(sheetW - w - 5, centerXMm - w / 2));
  const clampedY = Math.max(5, Math.min(sheetH - h - 5, centerYMm - h / 2));

  return {
    instanceId: `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    blockId: block.id,
    name: block.name,
    kind: block.kind,
    svg: block.svg,
    originalWidthMm: block.widthMm,
    originalHeightMm: block.heightMm,
    xMm: Number(clampedX.toFixed(2)),
    yMm: Number(clampedY.toFixed(2)),
    widthMm: w,
    heightMm: h,
    rotationDeg: 0,
  };
}
