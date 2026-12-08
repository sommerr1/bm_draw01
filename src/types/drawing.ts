export type BlockKind = 'Таблица' | 'Эскиз';

export interface ParsedBlock {
  id: string;
  name: string;
  kind: BlockKind;
  widthMm: number;
  heightMm: number;
  primitiveCount: number;
  hvRatio: number;
  layers: string[];
  svg: string;
  pageIndex?: number;
  pageTitle?: string;
}

export interface DxfParseStats {
  filename: string;
  detectedEncoding: string;
  totalEntities: number;
  filteredFrames: number;
  filteredNoise: number;
  clustersCount: number;
  tablesCount: number;
  sketchesCount: number;
  sanitizedLayers: number;
  warnings: string[];
}

export interface ParseDxfResponse {
  blocks: ParsedBlock[];
  stats: DxfParseStats;
}

export type SheetFormat = 'A4' | 'A3';
export type SheetOrientation = 'portrait' | 'landscape';

export interface PlacedBlock {
  instanceId: string;
  blockId: string;
  name: string;
  kind: BlockKind;
  svg: string;
  originalWidthMm: number;
  originalHeightMm: number;
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  rotationDeg: number;
}

export interface SheetPage {
  id: string;
  title: string;
  format: SheetFormat;
  orientation: SheetOrientation;
  blocks: PlacedBlock[];
}

export interface ExportPdfPayload {
  projectName?: string;
  fontId?: 'bazis' | 'dejavu' | 'narrow' | 'arial' | 'mono' | 'serif';
  fontItalic?: boolean;
  pages: Array<{
    id: string;
    format: SheetFormat;
    orientation: SheetOrientation;
    blocks: Array<{
      svg: string;
      xMm: number;
      yMm: number;
      widthMm: number;
      heightMm: number;
      rotationDeg: number;
    }>;
  }>;
}
