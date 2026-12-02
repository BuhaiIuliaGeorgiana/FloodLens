import csv
import json
import math
from pathlib import Path
import unicodedata
from xml.sax.saxutils import escape

import geopandas as gpd
import pandas as pd
from shapely.geometry import GeometryCollection, LineString, MultiLineString, Polygon
from shapely.ops import unary_union

from . import config
from .exposure import FLOOD_KEYWORDS, OK_STATUS, VALID_KEYWORDS, _find_path, _normalise
from .geo_utils import event_polygon, make_file, pick_metric_crs, polygons_only, read_geojson, write_geojson


def _lines_only(geometry):
    if geometry is None or geometry.is_empty:
        return None
    if geometry.geom_type in ("LineString", "MultiLineString"):
        return geometry
    if geometry.geom_type == "GeometryCollection":
        parts = [part for part in geometry.geoms if part.geom_type in ("LineString", "MultiLineString")]
        return unary_union(parts) if parts else None
    return None


def _polygon_union(path, metric_crs):
    polygons = read_geojson(path)
    if polygons.empty:
        return Polygon()
    return polygons_only(unary_union(polygons.to_crs(metric_crs).geometry))


def _value(value, fallback=""):
    if value is None:
        return fallback
    try:
        if pd.isna(value):
            return fallback
    except (TypeError, ValueError):
        pass
    return value


def _text(value, fallback=""):
    value = _value(value, fallback)
    if isinstance(value, float) and math.isfinite(value) and value.is_integer():
        return str(int(value))
    text = str(value).strip()
    return text if text else fallback


def _pdf_text(value):
    return unicodedata.normalize("NFKD", str(value)).encode("ascii", "ignore").decode("ascii")


def _metres(geometry):
    return round(float(geometry.length), 1) if geometry is not None and not geometry.is_empty else 0.0


def _geo_frame(records, crs):
    if records:
        return gpd.GeoDataFrame(records, geometry="geometry", crs=crs)
    return gpd.GeoDataFrame({"geometry": gpd.GeoSeries([], crs=crs)}, crs=crs)


def _write_reports(output_dir, summary, segments):
    columns = [
        "segment_id", "osm_id", "name_display", "fclass", "total_m", "valid_m",
        "affected_m", "affected_pct", "nodata_m", "observation_id",
        "observation_date", "source", "event_id",
    ]
    csv_path = output_dir / "road_report.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=columns)
        writer.writeheader()
        writer.writerows({column: segment.get(column) for column in columns} for segment in segments)

    summary_path = output_dir / "road_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    pdf_path = output_dir / "road_report.pdf"
    _write_pdf(pdf_path, summary, segments)
    return csv_path, summary_path, pdf_path


def _write_pdf(path, summary, segments):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    styles = getSampleStyleSheet()
    doc = SimpleDocTemplate(str(path), pagesize=A4, rightMargin=15 * mm, leftMargin=15 * mm)
    story = [
        Paragraph(_pdf_text("Analiza expunerii potentiale a drumurilor"), styles["Title"]),
        Paragraph(
            "Eveniment: {} · Observație: {} · Sursă: {}".format(
                escape(_pdf_text(summary["event_id"])),
                escape(_pdf_text(summary["observation_date"] or "indisponibil")),
                escape(_pdf_text(summary["source"])),
            ),
            styles["BodyText"],
        ),
        Spacer(1, 5 * mm),
    ]
    summary_rows = [
        [_pdf_text("Indicator"), _pdf_text("Valoare")],
        [_pdf_text("Segmente analizate"), str(summary["segments_total"])],
        [_pdf_text("Lungime totala"), f'{summary["total_m"]:.1f} m'],
        [_pdf_text("Lungime cu date valide"), f'{summary["valid_m"]:.1f} m'],
        [_pdf_text("Lungime posibil afectata"), f'{summary["affected_m"]:.1f} m'],
        [_pdf_text("Procent posibil afectat"), "indisponibil" if summary["affected_pct"] is None else f'{summary["affected_pct"]:.1f}%'],
        [_pdf_text("Lungime fara date suficiente"), f'{summary["nodata_m"]:.1f} m'],
    ]
    story.append(Table(summary_rows, hAlign="LEFT", colWidths=[75 * mm, 60 * mm]))
    story.extend([Spacer(1, 5 * mm), Paragraph(_pdf_text("Segmente"), styles["Heading2"])])

    table_rows = [["Nume", "OSM ID", "Analizat (m)", "Posibil afectat (m)", "Fara date (m)"]]
    for segment in sorted(segments, key=lambda row: row["affected_m"], reverse=True)[:100]:
        table_rows.append([
            Paragraph(escape(_pdf_text(segment["name_display"])), styles["BodyText"]),
            escape(_pdf_text(segment["osm_id"])),
            f'{segment["valid_m"]:.1f}',
            f'{segment["affected_m"]:.1f}',
            f'{segment["nodata_m"]:.1f}',
        ])
    story.append(Table(table_rows, repeatRows=1, hAlign="LEFT",
                       colWidths=[55 * mm, 25 * mm, 27 * mm, 32 * mm, 28 * mm]))
    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph(escape(_pdf_text(config.NOTE)), styles["BodyText"]))
    story.append(Paragraph(_pdf_text("Raportul listeaza maximum 100 de segmente, ordonate dupa lungimea posibil afectata."),
                           styles["BodyText"]))

    style = TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e6eef0")),
        ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#9aa7aa")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
    ])
    for element in story:
        if isinstance(element, Table):
            element.setStyle(style)
    doc.build(story)


def analyze_roads(event, observation, osm_data, output_dir):
    """Measure road lengths against an observation's valid and possible-flood areas."""
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    obs = _normalise(observation)
    if obs["status"] not in OK_STATUS:
        return {"status": "skipped", "reason": f"{obs['source']} observation is not ready", "files": []}

    flood_path = _find_path(obs, FLOOD_KEYWORDS)
    roads_path = osm_data.get("roads") if isinstance(osm_data, dict) else None
    if not flood_path or not Path(flood_path).is_file():
        return {"status": "skipped", "reason": "no flood GeoJSON found in the observation", "files": []}
    if not roads_path or not Path(roads_path).is_file():
        return {"status": "skipped", "reason": "no OSM roads GeoJSON available", "files": []}

    polygon = event_polygon(event)
    metric_crs = pick_metric_crs(polygon)
    event_metric = gpd.GeoSeries([polygon], crs=4326).to_crs(metric_crs).iloc[0]
    roads = read_geojson(roads_path)
    roads_metric = roads.to_crs(metric_crs) if not roads.empty else roads

    valid_path = _find_path(obs, VALID_KEYWORDS)
    valid_area = _polygon_union(valid_path, metric_crs).intersection(event_metric) \
        if valid_path and Path(valid_path).is_file() else Polygon()
    flood_area = _polygon_union(flood_path, metric_crs).intersection(event_metric)
    flood_area = flood_area.intersection(valid_area) if not valid_area.is_empty else Polygon()

    observation_id = _text(obs.get("observation_id"), "") or None
    observation_date = str(obs.get("date") or "")[:10] or None
    source = _text(obs.get("source"), "unknown")
    event_id = _text(event.get("event_id") or event.get("id"), "")
    segment_rows = []
    affected_rows = []
    nodata_rows = []

    for index, (_, row) in enumerate(roads_metric.iterrows()):
        road = _lines_only(row.geometry.intersection(event_metric))
        if road is None or road.is_empty:
            continue

        valid_line = _lines_only(road.intersection(valid_area)) if not valid_area.is_empty else None
        nodata_line = _lines_only(road.difference(valid_area))
        affected_line = _lines_only(valid_line.intersection(flood_area)) \
            if valid_line is not None and not flood_area.is_empty else None

        total_m = _metres(road)
        valid_m = _metres(valid_line)
        affected_m = _metres(affected_line)
        nodata_m = _metres(nodata_line)
        osm_id = _text(row.get("osm_id"), "")
        name = _text(row.get("name"), "fără nume")
        base = {
            "segment_id": _text(row.get("segment_id"), f"{osm_id or 'segment'}-{index}"),
            "osm_id": osm_id,
            "name_display": name,
            "fclass": _text(row.get("fclass"), ""),
            "observation_id": observation_id,
            "observation_date": observation_date,
            "source": source,
            "event_id": event_id,
        }
        segment_rows.append({
            **base,
            "total_m": total_m,
            "valid_m": valid_m,
            "affected_m": affected_m,
            "affected_pct": round(affected_m / valid_m * 100, 1) if valid_m > 0 else None,
            "nodata_m": nodata_m,
            "geometry": road,
        })
        if affected_line is not None and affected_m > 0:
            affected_rows.append({**base, "affected_m": affected_m, "geometry": affected_line})
        if nodata_line is not None and nodata_m > 0:
            nodata_rows.append({**base, "nodata_m": nodata_m, "geometry": nodata_line})

    segment_gdf = _geo_frame(segment_rows, metric_crs)
    affected_gdf = _geo_frame(affected_rows, metric_crs)
    nodata_gdf = _geo_frame(nodata_rows, metric_crs)
    segment_path = Path(write_geojson(segment_gdf, out / "road_segments.geojson"))
    affected_path = Path(write_geojson(affected_gdf, out / "road_affected.geojson"))
    nodata_path = Path(write_geojson(nodata_gdf, out / "road_nodata.geojson"))

    total_m = round(sum(row["total_m"] for row in segment_rows), 1)
    valid_m = round(sum(row["valid_m"] for row in segment_rows), 1)
    affected_m = round(sum(row["affected_m"] for row in segment_rows), 1)
    nodata_m = round(sum(row["nodata_m"] for row in segment_rows), 1)
    summary = {
        "event_id": event_id,
        "observation_id": observation_id,
        "observation_date": observation_date,
        "source": source,
        "segments_total": len(segment_rows),
        "segments_affected": len(affected_rows),
        "segments_nodata": len(nodata_rows),
        "total_m": total_m,
        "valid_m": valid_m,
        "affected_m": affected_m,
        "affected_pct": round(affected_m / valid_m * 100, 1) if valid_m > 0 else None,
        "nodata_m": nodata_m,
        "note": config.NOTE,
    }
    csv_path, summary_path, pdf_path = _write_reports(out, summary, segment_rows)
    files = [
        make_file("road_segments", segment_path, segment_gdf),
        make_file("road_affected", affected_path, affected_gdf),
        make_file("road_nodata", nodata_path, nodata_gdf),
        make_file("road_report_pdf", pdf_path),
        make_file("road_report_csv", csv_path),
        make_file("road_summary", summary_path),
    ]
    return {"status": "ready", "summary": summary, "files": files}
