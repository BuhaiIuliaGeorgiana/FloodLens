import json
import unicodedata
from datetime import datetime, timezone

from pyproj import Geod
from shapely.geometry import Point, shape
from shapely.geometry.polygon import orient
from shapely.ops import unary_union
from shapely.validation import make_valid

from .config import STORAGE_BUCKET
from .supabase_client import supabase

_GEOD = Geod(ellps="WGS84")
_LAYER_TYPES = ("flood_extent", "valid_coverage")


class ExposureDataError(ValueError):
    pass


def normalize_search_text(value: str) -> str:
    decomposed = unicodedata.normalize("NFD", value.casefold())
    return "".join(char for char in decomposed if unicodedata.category(char) != "Mn")


def _address(property_row: dict) -> str:
    street = " ".join(
        part for part in (property_row.get("street"), property_row.get("street_number")) if part
    )
    return ", ".join(
        part for part in (
            street,
            property_row.get("address_details"),
            property_row.get("locality"),
            property_row.get("county"),
            property_row.get("country"),
        ) if part
    )


def match_clients(clients: list[dict], properties: list[dict], query: str, limit: int) -> list[dict]:
    needle = normalize_search_text(query.strip())
    properties_by_client: dict[str, list[dict]] = {}
    for property_row in properties:
        properties_by_client.setdefault(property_row["client_id"], []).append(property_row)

    matches = []
    for client in sorted(clients, key=lambda row: normalize_search_text(row.get("name") or "")):
        client_properties = properties_by_client.get(client["id"], [])
        client_matches = needle in normalize_search_text(client.get("name") or "")
        property_matches = [
            row for row in client_properties
            if needle in normalize_search_text(" ".join((
                row.get("name") or "",
                _address(row),
            )))
        ]
        if client_matches:
            matches.append({"client": client, "properties": client_properties})
        elif property_matches:
            matches.append({"client": client, "properties": property_matches})
        if len(matches) >= limit:
            break
    return matches


def _polygon_parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    if geometry.geom_type == "MultiPolygon":
        return list(geometry.geoms)
    if geometry.geom_type == "GeometryCollection":
        return [part for item in geometry.geoms for part in _polygon_parts(item)]
    return []


def _valid_polygonal(geometry):
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    polygons = _polygon_parts(geometry)
    return unary_union(polygons) if polygons else None


def _geojson_polygon_union(document: dict):
    if document.get("type") != "FeatureCollection" or not isinstance(document.get("features"), list):
        raise ExposureDataError("Stratul de expunere nu este un GeoJSON FeatureCollection valid.")
    geometries = []
    for feature in document["features"]:
        raw_geometry = (feature or {}).get("geometry")
        if not raw_geometry:
            continue
        try:
            geometry = _valid_polygonal(shape(raw_geometry))
        except (TypeError, ValueError) as exc:
            raise ExposureDataError("Stratul de expunere conține o geometrie invalidă.") from exc
        if geometry is not None:
            geometries.append(geometry)
    return unary_union(geometries) if geometries else None


def _utc_day(value) -> str:
    if not value:
        return ""
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return ""
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).date().isoformat()


def _read_layer(storage, storage_path: str):
    try:
        downloaded = storage.from_(STORAGE_BUCKET).download(storage_path)
        document = json.loads(downloaded)
    except (ValueError, TypeError) as exc:
        raise ExposureDataError("Un strat al evenimentului nu poate fi citit.") from exc
    return _geojson_polygon_union(document)


def _event_masks(event_id: str, day: str, run_id: str | None, event_area, db):
    query = (
        db.table("event_layers")
        .select("source,observation_id,acquired_at,run_id,layer_type,storage_path")
        .eq("event_id", event_id)
        .eq("status", "available")
        .eq("kind", "geojson")
        .in_("layer_type", list(_LAYER_TYPES))
    )
    if run_id:
        query = query.eq("run_id", run_id)
    rows = query.execute().data or []

    grouped = {}
    for row in rows:
        if not row.get("observation_id") or not row.get("acquired_at") or not row.get("storage_path"):
            continue
        if day != "all" and _utc_day(row["acquired_at"]) != day:
            continue
        key = (row.get("source"), row["observation_id"], row["acquired_at"], row.get("run_id"))
        grouped.setdefault(key, {}).setdefault(row["layer_type"], []).append(row)

    coverage_parts = []
    flood_parts = []
    for parts in grouped.values():
        if any(len(parts.get(layer_type, [])) != 1 for layer_type in _LAYER_TYPES):
            continue
        storage = db.storage
        coverage = _read_layer(storage, parts["valid_coverage"][0]["storage_path"])
        flood = _read_layer(storage, parts["flood_extent"][0]["storage_path"])
        if coverage is None:
            continue
        if event_area is not None:
            coverage = _valid_polygonal(coverage.intersection(event_area))
            if coverage is None:
                continue
        valid = coverage
        if flood is not None:
            wet = _valid_polygonal(flood.intersection(valid))
            if wet is not None:
                flood_parts.append(wet)
        coverage_parts.append(valid)

    coverage = unary_union(coverage_parts) if coverage_parts else None
    flood = unary_union(flood_parts) if flood_parts else None
    return coverage, flood, bool(grouped)


def _property_geometry(property_row: dict):
    boundary = property_row.get("boundary_geojson")
    if boundary:
        try:
            geometry = _valid_polygonal(shape(boundary))
        except (TypeError, ValueError):
            geometry = None
        if geometry is not None:
            return geometry
    longitude, latitude = property_row.get("longitude"), property_row.get("latitude")
    if longitude is not None and latitude is not None:
        return Point(longitude, latitude)
    return None


def _area_ha(geometry) -> float:
    area = 0.0
    for polygon in _polygon_parts(geometry):
        square_metres, _ = _GEOD.geometry_area_perimeter(orient(polygon, sign=1.0))
        area += abs(square_metres)
    return area / 10_000


def _bounds_and_centroid(geometry):
    if geometry is None or geometry.is_empty:
        return None, None
    west, south, east, north = geometry.bounds
    centroid = geometry.centroid
    return [west, south, east, north], [centroid.x, centroid.y]


def _exposure(property_row: dict, geometry, event_area, coverage, flood, masks_available: bool) -> dict:
    if (
        not masks_available
        or geometry is None
        or event_area is None
        or not property_row.get("location_verified")
        or coverage is None
    ):
        return {"status": "no_data", "flooded_ha": None, "analysed_ha": None}

    if geometry.geom_type == "Point":
        if not coverage.covers(geometry):
            return {"status": "no_data", "flooded_ha": None, "analysed_ha": None}
        affected = flood is not None and flood.covers(geometry)
        return {
            "status": "affected" if affected else "not_affected",
            "flooded_ha": None,
            "analysed_ha": None,
        }

    total_ha = _area_ha(geometry)
    valid_geometry = _valid_polygonal(geometry.intersection(coverage))
    wet_geometry = (
        _valid_polygonal(valid_geometry.intersection(flood))
        if valid_geometry is not None and flood is not None else None
    )
    analysed_ha = min(total_ha, _area_ha(valid_geometry)) if valid_geometry is not None else 0.0
    flooded_ha = min(analysed_ha, _area_ha(wet_geometry)) if wet_geometry is not None else 0.0
    unknown_ha = max(0.0, total_ha - analysed_ha)
    status = "affected" if flooded_ha > 0 else (
        "no_data" if analysed_ha == 0 or unknown_ha > total_ha * 1e-8 else "not_affected"
    )
    return {
        "status": status,
        "flooded_ha": round(flooded_ha, 3),
        "analysed_ha": round(analysed_ha, 3),
    }


def _result_property(property_row: dict, event_area, coverage, flood, masks_available: bool) -> dict:
    geometry = _property_geometry(property_row)
    bbox, centroid = _bounds_and_centroid(geometry)
    outside_event_area = bool(
        geometry is not None and event_area is not None and not geometry.intersects(event_area)
    )
    address = _address(property_row)
    return {
        "id": property_row["id"],
        "label": property_row.get("name") or address,
        "address": address,
        "locality": property_row.get("locality"),
        "bbox": bbox,
        "centroid": centroid,
        "outside_event_area": outside_event_area,
        "approximate_location": not property_row.get("location_verified") or not property_row.get("boundary_geojson"),
        "exposure": _exposure(property_row, geometry, event_area, coverage, flood, masks_available),
    }


def _portfolio_rows(query):
    rows = []
    while True:
        batch = query.order("id").range(len(rows), len(rows) + 499).execute().data or []
        rows.extend(batch)
        if len(batch) < 500:
            return rows


def search_event_properties(
    event: dict, query: str, limit: int, day: str = "all", run_id: str | None = None, db=supabase, offset: int = 0
) -> dict:
    company_id = event.get("company_id")
    if not company_id:
        return {"event_id": event["id"], "query": query, "results": []}

    clients = _portfolio_rows(
        db.table("company_clients")
        .select("id,name")
        .eq("company_id", company_id)
        .is_("archived_at", "null")
    )
    properties = _portfolio_rows(
        db.table("client_properties")
        .select(
            "id,client_id,name,country,county,locality,street,street_number,address_details,"
            "longitude,latitude,location_verified,boundary_geojson"
        )
        .eq("company_id", company_id)
        .is_("archived_at", "null")
    )

    event_area = None
    if event.get("aoi_geojson"):
        try:
            event_area = _valid_polygonal(shape(event["aoi_geojson"]))
        except (TypeError, ValueError) as exc:
            raise ExposureDataError("Zona evenimentului nu conține o geometrie validă.") from exc
    active_client_ids = {row["id"] for row in clients}
    eligible = [row for row in properties if event_area is not None and row["client_id"] in active_client_ids
                and (geometry := _property_geometry(row)) is not None and geometry.intersects(event_area)]
    client_ids = {row["client_id"] for row in eligible}
    groups = match_clients([c for c in clients if c["id"] in client_ids], eligible, query, offset + limit + 1)[offset:]
    has_more = len(groups) > limit
    groups = groups[:limit]
    if not groups:
        return {"event_id": event["id"], "query": query, "results": []}
    coverage, flood, masks_available = _event_masks(event["id"], day, run_id, event_area, db)

    results = []
    for group in groups:
        results.append({
            "client": {"id": group["client"]["id"], "name": group["client"]["name"]},
            "properties": [
                _result_property(row, event_area, coverage, flood, masks_available)
                for row in group["properties"]
            ],
        })
    return {"event_id": event["id"], "query": query, "results": results, "has_more": has_more}
