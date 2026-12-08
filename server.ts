import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import JSZip from 'jszip';
import multer from 'multer';
import { buildSampleBazisDxfBuffer, parseDxfToBlocks } from './server/dxfProcessor.js';
import { bakePagesToPdfBuffer } from './server/pdfBaker.js';
import { getDrawingFontPreset } from './shared/drawingFonts.js';
import type { ExportPdfPayload } from './src/types/drawing.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '100mb' }));

  app.post('/api/parse-dxf', (req, res) => {
    upload.single('file')(req, res, (uploadErr) => {
      if (uploadErr) {
        const msg = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        console.error('[DXF UPLOAD ERROR]', uploadErr);
        res.status(400).json({
          error: `Ошибка загрузки файла: ${msg}`,
          stage: 'multer_upload',
        });
        return;
      }

      try {
        if (!req.file || !req.file.buffer) {
          res.status(400).json({
            error: 'Файл не передан. Выберите .dxf файл.',
            stage: 'upload_validation',
          });
          return;
        }

        const rawName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
        const result = parseDxfToBlocks(req.file.buffer, rawName || 'drawing.dxf');
        res.json(result);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error('[DXF PARSE ERROR]', error.stack || error.message);
        res.status(400).json({
          error: error.message,
          stage: 'dxf_parsing',
          traceback: error.stack || '',
        });
      }
    });
  });

  app.post('/api/sample-dxf', (_req, res) => {
    try {
      const sampleBuffer = buildSampleBazisDxfBuffer();
      const result = parseDxfToBlocks(sampleBuffer, 'Шкаф_ШК-1600_Базис.dxf');
      res.json(result);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      console.error('[SAMPLE DXF ERROR]', error.stack || error.message);
      res.status(500).json({
        error: error.message,
        stage: 'sample_generation',
        traceback: error.stack || '',
      });
    }
  });

  app.get('/api/sample-dxf-file', (_req, res) => {
    const sampleBuffer = buildSampleBazisDxfBuffer();
    res.setHeader('Content-Type', 'application/dxf');
    res.setHeader('Content-Disposition', 'attachment; filename="sample_bazis_shk1600.dxf"');
    res.send(sampleBuffer);
  });

  app.get('/api/fonts/:fontId', (req, res) => {
    const preset = getDrawingFontPreset(req.params.fontId);
    const wantItalic = req.query.style === 'italic';
    const rawFontPath = wantItalic ? preset.italicPath : preset.regularPath;
    const absFontPath = path.isAbsolute(rawFontPath)
      ? rawFontPath
      : path.resolve(__dirname, rawFontPath);
    if (!fs.existsSync(absFontPath)) {
      res.status(404).json({ error: 'Шрифт не найден на сервере.' });
      return;
    }
    res.setHeader('Content-Type', 'font/ttf');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(absFontPath);
  });

  app.post('/api/export-pdf', async (req, res) => {
    try {
      const payload = req.body as ExportPdfPayload;
      const pdfBuffer = await bakePagesToPdfBuffer(payload);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="assembly-drawings.pdf"');
      res.send(pdfBuffer);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      console.error('[PDF EXPORT ERROR]', error.stack || error.message);
      res.status(500).json({
        error: error.message,
        stage: 'pdf_baking',
        traceback: error.stack || '',
      });
    }
  });

  app.get('/api/download-python-bundle', async (_req, res) => {
    try {
      const pythonDir = path.resolve(__dirname, 'python_mvp');
      const zip = new JSZip();

      const addDir = (dirPath: string, zipPrefix: string) => {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dirPath, entry.name);
          const rel = zipPrefix ? `${zipPrefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            addDir(full, rel);
          } else {
            zip.file(rel, fs.readFileSync(full));
          }
        }
      };

      addDir(pythonDir, 'bazis-dxf-pdf-python');
      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="bazis-dxf-pdf-python-mvp.zip"',
      );
      res.send(zipBuffer);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      console.error('[ZIP BUNDLE ERROR]', error.stack || error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // Ensure /api/* routes always return JSON on 404 or unhandled errors (never HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API маршрут не найден.' });
  });

  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const error = err instanceof Error ? err : new Error(String(err));
    console.error('[API UNHANDLED ERROR]', error.stack || error.message);
    res.status(500).json({
      error: error.message,
      stage: 'api_middleware',
      traceback: error.stack || '',
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
