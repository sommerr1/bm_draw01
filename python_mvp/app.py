import io
import math
import re
import traceback
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import List, Literal, Optional

import ezdxf
from ezdxf import bbox as ezdxf_bbox
from ezdxf import recover
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from reportlab.graphics import renderPDF
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas as pdf_canvas
from shapely.geometry import MultiPolygon, Polygon, box
from shapely.ops import unary_union
from svglib.svglib import svg2rlg

MERGE_GAP = 4.5  # мм
MAX_FRAME_W = 400.0
MAX_FRAME_H = 280.0
MIN_NOISE_W = 15.0
MIN_NOISE_H = 15.0
TABLE_HV_THRESHOLD = 0.85

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

app = FastAPI(title="Базис-Компоновщик DXF -> PDF (Python FastAPI MVP)")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class PlacedBlockIn(BaseModel):
    svg: str
    xMm: float
    yMm: float
    widthMm: float
    heightMm: float
    rotationDeg: float = 0.0


class PageIn(BaseModel):
    id: str
    format: Literal["A4", "A3"] = "A4"
    orientation: Literal["portrait", "landscape"] = "portrait"
    blocks: List[PlacedBlockIn] = []


class ExportPdfRequest(BaseModel):
    projectName: Optional[str] = "Сборочные чертежи"
    pages: List[PageIn]


def fix_bazis_dxf_bytes(raw_bytes: bytes) -> tuple[str, str, int]:
    """
    Читает сырые байты DXF из Базис-Мебельщика (cp1251),
    заменяет $DWGCODEPAGE на UTF-8 и чистит битые имена слоев (???? -> Layer_N).
    """
    try:
        decoded = raw_bytes.decode("cp1251", errors="replace")
        encoding_info = "cp1251 -> UTF-8"
    except Exception:
        decoded = raw_bytes.decode("utf-8", errors="replace")
        encoding_info = "utf-8 (fallback)"

    # Заменяем объявление кодовой страницы $DWGCODEPAGE на UTF-8
    decoded = re.sub(
        r"(\$DWGCODEPAGE\r?\n\s*3\r?\n\s*)([^\r\n]+)",
        r"\1UTF-8",
        decoded,
        flags=re.IGNORECASE,
    )

    sanitized_count = 0
    layer_counter = 1

    def _clean_layer(match: re.Match) -> str:
        nonlocal sanitized_count, layer_counter
        sanitized_count += 1
        prefix = match.group(1)
        cleaned = re.sub(r"\?+", "", match.group(2)).strip()
        suffix = f"_{cleaned}" if cleaned else ""
        replacement = f"{prefix}Layer_{layer_counter}{suffix}"
        layer_counter += 1
        return replacement

    decoded = re.sub(
        r"^(\s*2\r?\n)([^\r\n]*\?{2,}[^\r\n]*)",
        _clean_layer,
        decoded,
        flags=re.MULTILINE,
    )

    return decoded, encoding_info, sanitized_count


def _extract_segments_from_entity(entity) -> List[tuple[float, float, float, float]]:
    dxftype = entity.dxftype()
    segs: List[tuple[float, float, float, float]] = []
    if dxftype == "LINE":
        s = entity.dxf.start
        e = entity.dxf.end
        segs.append((float(s.x), float(s.y), float(e.x), float(e.y)))
    elif dxftype == "LWPOLYLINE":
        pts = list(entity.get_points("xy"))
        for idx in range(len(pts) - 1):
            segs.append((pts[idx][0], pts[idx][1], pts[idx + 1][0], pts[idx + 1][1]))
        if entity.closed and len(pts) > 2:
            segs.append((pts[-1][0], pts[-1][1], pts[0][0], pts[0][1]))
    elif dxftype == "POLYLINE":
        pts = [(float(v.dxf.location.x), float(v.dxf.location.y)) for v in entity.vertices]
        for idx in range(len(pts) - 1):
            segs.append((pts[idx][0], pts[idx][1], pts[idx + 1][0], pts[idx + 1][1]))
        if entity.is_closed and len(pts) > 2:
            segs.append((pts[-1][0], pts[-1][1], pts[0][0], pts[0][1]))
    return segs


def _is_hv_segment(x1: float, y1: float, x2: float, y2: float) -> bool:
    dx = abs(x2 - x1)
    dy = abs(y2 - y1)
    if math.hypot(dx, dy) < 1e-4:
        return True
    if dy <= 0.05 or dx <= 0.05:
        return True
    return min(dx, dy) / max(dx, dy) < 0.01


def _escape_xml(val: str) -> str:
    return (
        val.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _render_entities_svg(
    entities: list, bounds: tuple[float, float, float, float]
) -> tuple[str, float, float]:
    minx, miny, maxx, maxy = bounds
    w_mm = max(1.0, maxx - minx)
    h_mm = max(1.0, maxy - miny)

    max_text_h = 3.5
    for ent in entities:
        if ent.dxftype() in ("TEXT", "MTEXT"):
            th = float(getattr(ent.dxf, "height", getattr(ent.dxf, "char_height", 3.5)))
            if th > max_text_h:
                max_text_h = th

    # Запас по краям SVG, чтобы повернутые размерные числа не обрезались
    pad = round(max(4.5, max_text_h * 1.3), 2)
    vb_w = round(w_mm + pad * 2, 2)
    vb_h = round(h_mm + pad * 2, 2)
    stroke_w = max(0.22, min(0.45, max(w_mm, h_mm) * 0.0022))

    def mx(x: float) -> float:
        return round(x - minx + pad, 3)

    def my(y: float) -> float:
        return round(maxy - y + pad, 3)

    parts: List[str] = []
    for ent in entities:
        t = ent.dxftype()
        if t == "LINE":
            s = ent.dxf.start
            e = ent.dxf.end
            parts.append(
                f'<line x1="{mx(s.x)}" y1="{my(s.y)}" x2="{mx(e.x)}" y2="{my(e.y)}" '
                f'stroke="#111827" stroke-width="{stroke_w:.3f}" stroke-linecap="round" />'
            )
        elif t in ("LWPOLYLINE", "POLYLINE"):
            segs = _extract_segments_from_entity(ent)
            for x1, y1, x2, y2 in segs:
                parts.append(
                    f'<line x1="{mx(x1)}" y1="{my(y1)}" x2="{mx(x2)}" y2="{my(y2)}" '
                    f'stroke="#111827" stroke-width="{stroke_w:.3f}" stroke-linecap="round" />'
                )
        elif t == "CIRCLE":
            c = ent.dxf.center
            r = float(ent.dxf.radius)
            parts.append(
                f'<circle cx="{mx(c.x)}" cy="{my(c.y)}" r="{r:.3f}" '
                f'fill="none" stroke="#111827" stroke-width="{stroke_w:.3f}" />'
            )
        elif t == "ARC":
            c = ent.dxf.center
            r = float(ent.dxf.radius)
            sa = math.radians(float(ent.dxf.start_angle))
            ea = math.radians(float(ent.dxf.end_angle))
            while ea < sa:
                ea += math.pi * 2
            steps = 24
            pts = []
            for k in range(steps + 1):
                ang = sa + (ea - sa) * k / steps
                pts.append((c.x + r * math.cos(ang), c.y + r * math.sin(ang)))
            d = " ".join(
                f"{'M' if idx == 0 else 'L'}{mx(px)},{my(py)}"
                for idx, (px, py) in enumerate(pts)
            )
            parts.append(
                f'<path d="{d}" fill="none" stroke="#111827" stroke-width="{stroke_w:.3f}" />'
            )
        elif t in ("TEXT", "MTEXT"):
            txt = ent.plain_text() if t == "MTEXT" else str(ent.dxf.text)
            txt = txt.replace("%%c", "Ø").replace("%%d", "°").replace("%%p", "±").strip()
            if not txt:
                continue
            ins = ent.dxf.insert
            px, py = float(ins.x), float(ins.y)
            anchor = "start"
            if t == "TEXT":
                halign = int(getattr(ent.dxf, "halign", 0))
                valign = int(getattr(ent.dxf, "valign", 0))
                if halign in (1, 4):
                    anchor = "middle"
                elif halign == 2:
                    anchor = "end"
                if (halign != 0 or valign != 0) and hasattr(ent.dxf, "align_point"):
                    ap = ent.dxf.align_point
                    px, py = float(ap.x), float(ap.y)
            rot = float(getattr(ent.dxf, "rotation", 0.0))
            h = max(2.2, float(getattr(ent.dxf, "height", getattr(ent.dxf, "char_height", 3.5))))
            tx, ty = mx(px), my(py)
            rot_attr = f' transform="rotate({-rot:.2f} {tx} {ty})"' if abs(rot) > 0.1 else ""
            anchor_attr = f' text-anchor="{anchor}"' if anchor != "start" else ""
            parts.append(
                f'<text x="{tx}" y="{ty}" font-family="DejaVu Sans, sans-serif" '
                f'font-size="{h:.2f}" fill="#111827"{anchor_attr}{rot_attr}>{_escape_xml(txt.splitlines()[0])}</text>'
            )

    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {vb_w} {vb_h}" width="{vb_w}mm" height="{vb_h}mm">'
        f'{"".join(parts)}</svg>'
    )
    return svg, vb_w, vb_h


@app.get("/")
async def serve_index():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.post("/api/parse-dxf")
async def parse_dxf_endpoint(file: UploadFile = File(...)):
    stage = "reading_upload"
    try:
        raw_bytes = await file.read()
        if not raw_bytes:
            raise ValueError("Загруженный DXF файл пуст.")

        stage = "fixing_cp1251_encoding"
        dxf_text, encoding_info, sanitized_layers = fix_bazis_dxf_bytes(raw_bytes)

        stage = "ezdxf_recover_read"
        # ezdxf.recover.read принимает бинарный поток; кодируем исправленный DXF в UTF-8
        utf8_stream = io.BytesIO(dxf_text.encode("utf-8"))
        doc, auditor = recover.read(utf8_stream)
        msp = doc.modelspace()

        stage = "bbox_extraction_and_filtering"
        items = []
        filtered_frames = 0
        for entity in msp:
            try:
                ext = ezdxf_bbox.extents([entity])
                if not ext.has_data:
                    continue
                minx, miny = float(ext.extmin.x), float(ext.extmin.y)
                maxx, maxy = float(ext.extmax.x), float(ext.extmax.y)
                w = maxx - minx
                h = maxy - miny
                if w > MAX_FRAME_W and h > MAX_FRAME_H:
                    filtered_frames += 1
                    continue
                geom = box(minx, miny, maxx, maxy)
                items.append((entity, geom))
            except Exception:
                continue

        if not items:
            raise ValueError(
                "В modelspace не найдено геометрии после фильтрации внешних рамок (> 400×280 мм)."
            )

        stage = "shapely_unary_union_clustering"
        geom_items = [
            (ent, geom) for ent, geom in items if ent.dxftype() not in ("TEXT", "MTEXT")
        ]
        text_items = [
            (ent, geom) for ent, geom in items if ent.dxftype() in ("TEXT", "MTEXT")
        ]

        if geom_items:
            buffered = [geom.buffer(MERGE_GAP / 2.0) for _, geom in geom_items]
            merged = unary_union(buffered)
            if isinstance(merged, Polygon):
                cluster_polys = [merged]
            elif isinstance(merged, MultiPolygon):
                cluster_polys = list(merged.geoms)
            else:
                cluster_polys = [
                    g for g in getattr(merged, "geoms", []) if isinstance(g, Polygon)
                ]
        else:
            cluster_polys = []

        cluster_entity_lists = [
            [ent for ent, geom in geom_items if poly.intersects(geom)]
            for poly in cluster_polys
        ]

        # Привязываем каждый текст к ближайшему/содержащему геометрическому кластеру
        for ent, t_geom in text_items:
            if not cluster_polys:
                break
            best_idx = -1
            best_dist = float("inf")
            for idx_p, poly in enumerate(cluster_polys):
                d = poly.distance(t_geom)
                if d < best_dist:
                    best_dist = d
                    best_idx = idx_p
            if best_idx >= 0 and best_dist <= 10.0:
                cluster_entity_lists[best_idx].append(ent)

        stage = "cluster_classification_and_svg"
        blocks = []
        filtered_noise = 0
        tables_count = 0
        sketches_count = 0

        for idx, c_entities in enumerate(cluster_entity_lists):
            if not c_entities:
                continue

            ext = ezdxf_bbox.extents(c_entities)
            if not ext.has_data:
                continue
            minx, miny = float(ext.extmin.x), float(ext.extmin.y)
            maxx, maxy = float(ext.extmax.x), float(ext.extmax.y)
            w_mm = round(maxx - minx, 2)
            h_mm = round(maxy - miny, 2)

            if w_mm < MIN_NOISE_W and h_mm < MIN_NOISE_H:
                filtered_noise += 1
                continue
            if w_mm > MAX_FRAME_W and h_mm > MAX_FRAME_H and len(c_entities) <= 10:
                filtered_frames += 1
                continue

            hv_count = 0
            total_segs = 0
            curved_count = 0
            text_count = 0
            word_text_count = 0
            layers = set()

            for ent in c_entities:
                layers.add(getattr(ent.dxf, "layer", "0"))
                et = ent.dxftype()
                if et in ("CIRCLE", "ARC", "ELLIPSE", "SPLINE"):
                    curved_count += 1
                elif et in ("TEXT", "MTEXT"):
                    text_count += 1
                    txt_val = ent.plain_text() if et == "MTEXT" else str(ent.dxf.text)
                    if re.search(r"[A-Za-zА-Яа-яЁё]{2,}", txt_val):
                        word_text_count += 1
                for x1, y1, x2, y2 in _extract_segments_from_entity(ent):
                    total_segs += 1
                    if _is_hv_segment(x1, y1, x2, y2):
                        hv_count += 1

            non_text_count = len(c_entities) - text_count
            denom = total_segs + curved_count * 2
            hv_ratio = (hv_count / denom) if denom > 0 else 0.0
            has_tabular_text = (
                text_count >= 4
                and word_text_count >= 2
                and text_count >= non_text_count * 0.08
            )
            is_orthogonal_grid = (
                total_segs >= 6
                and hv_ratio > 0.90
                and (
                    curved_count == 0
                    or (
                        curved_count <= 1
                        and text_count >= 10
                        and word_text_count >= 4
                        and text_count >= non_text_count * 0.2
                    )
                )
            )
            is_table = has_tabular_text and is_orthogonal_grid
            kind = "Таблица" if is_table else "Эскиз"
            if is_table:
                tables_count += 1
                name = f"Таблица #{tables_count}"
            else:
                sketches_count += 1
                name = f"Эскиз #{sketches_count}"

            svg, vb_w, vb_h = _render_entities_svg(c_entities, (minx, miny, maxx, maxy))
            blocks.append(
                {
                    "id": f"blk_{idx + 1}_{uuid.uuid4().hex[:5]}",
                    "name": name,
                    "kind": kind,
                    "widthMm": vb_w,
                    "heightMm": vb_h,
                    "primitiveCount": len(c_entities),
                    "hvRatio": round(hv_ratio, 3),
                    "layers": sorted(layers),
                    "svg": svg,
                }
            )

        return {
            "blocks": blocks,
            "stats": {
                "filename": file.filename or "drawing.dxf",
                "detectedEncoding": encoding_info,
                "totalEntities": len(items),
                "filteredFrames": filtered_frames,
                "filteredNoise": filtered_noise,
                "clustersCount": len(blocks),
                "tablesCount": tables_count,
                "sketchesCount": sketches_count,
                "sanitizedLayers": sanitized_layers,
                "warnings": [str(err) for err in auditor.errors[:5]],
            },
        }
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[DXF ERROR @ {stage}] {exc}\n{tb}", flush=True)
        return JSONResponse(
            status_code=400,
            content={
                "error": str(exc),
                "stage": stage,
                "traceback": tb,
            },
        )


@app.post("/api/export-pdf")
async def export_pdf_endpoint(payload: ExportPdfRequest):
    if not payload.pages:
        raise HTTPException(status_code=400, detail="Список листов пуст.")

    try:
        out_buf = io.BytesIO()
        c = pdf_canvas.Canvas(out_buf)
        c.setTitle(payload.projectName or "Сборочные чертежи")

        for page in payload.pages:
            base_w, base_h = (297.0, 420.0) if page.format == "A3" else (210.0, 297.0)
            page_w_mm, page_h_mm = (
                (base_h, base_w) if page.orientation == "landscape" else (base_w, base_h)
            )
            page_w_pt = page_w_mm * mm
            page_h_pt = page_h_mm * mm
            c.setPageSize((page_w_pt, page_h_pt))

            for blk in page.blocks:
                svg_stream = io.BytesIO(blk.svg.encode("utf-8"))
                drawing = svg2rlg(svg_stream)
                if drawing is None or drawing.width <= 0 or drawing.height <= 0:
                    continue

                target_w_pt = blk.widthMm * mm
                target_h_pt = blk.heightMm * mm
                sx = target_w_pt / drawing.width
                sy = target_h_pt / drawing.height

                # Координаты ReportLab идут снизу вверх, Konva/HTML — сверху вниз
                x_pt = blk.xMm * mm
                y_top_pt = page_h_pt - blk.yMm * mm

                c.saveState()
                c.translate(x_pt, y_top_pt)
                if abs(blk.rotationDeg) > 0.01:
                    c.rotate(-blk.rotationDeg)
                c.scale(sx, sy)
                renderPDF.draw(drawing, c, 0, -drawing.height)
                c.restoreState()

            c.showPage()

        c.save()
        out_buf.seek(0)
        return Response(
            content=out_buf.getvalue(),
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="assembly-drawings.pdf"'},
        )
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[PDF EXPORT ERROR] {exc}\n{tb}", flush=True)
        return JSONResponse(
            status_code=500,
            content={"error": str(exc), "traceback": tb},
        )
