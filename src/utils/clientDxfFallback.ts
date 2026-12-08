import { parseDxfTextToBlocks } from '../../shared/dxfCore';
import type { ParseDxfResponse } from '../types/drawing';

function decodeDxfBytesBrowser(bytes: Uint8Array): {
  text: string;
  detectedEncoding: string;
  sanitizedLayers: number;
} {
  const latin1Probe = new TextDecoder('latin1').decode(
    bytes.subarray(0, Math.min(bytes.length, 4096)),
  );
  const hasCp1251 = /\$DWGCODEPAGE[\s\S]{0,40}ANSI_1251/i.test(latin1Probe);

  let text = '';
  let detectedEncoding = 'cp1251 -> UTF-8 (локально)';

  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!hasCp1251) {
      text = utf8;
      detectedEncoding = 'UTF-8 (локально)';
    } else {
      text = new TextDecoder('windows-1251').decode(bytes);
    }
  } catch {
    text = new TextDecoder('windows-1251').decode(bytes);
  }

  text = text.replace(/(\$DWGCODEPAGE\r?\n\s*3\r?\n\s*)([^\r\n]+)/gi, '$1UTF-8');

  let sanitizedLayers = 0;
  let seq = 1;
  text = text.replace(/^(\s*2\r?\n)([^\r\n]*\?{2,}[^\r\n]*)/gm, (_m, prefix, badName) => {
    sanitizedLayers += 1;
    const cleaned = String(badName).replace(/\?+/g, '').trim();
    return `${prefix}${cleaned ? `Layer_${cleaned}_${seq++}` : `Layer_${seq++}`}`;
  });

  return { text, detectedEncoding, sanitizedLayers };
}

export async function parseDxfInBrowser(file: File): Promise<ParseDxfResponse> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const { text, detectedEncoding, sanitizedLayers } = decodeDxfBytesBrowser(bytes);
  return parseDxfTextToBlocks(text, file.name, detectedEncoding, sanitizedLayers);
}
