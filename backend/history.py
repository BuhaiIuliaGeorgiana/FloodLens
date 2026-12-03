from __future__ import annotations

import json
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from typing import Any

from shapely.geometry import mapping, shape
from shapely.ops import unary_union
from concurrent.futures import ThreadPoolExecutor

GDACS_SEARCH_URL = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH"
GROUPING_GAP_DAYS = 14
CANDIDATE_BUFFER_DEG = 2.0

GROUPING_RULE_DESCRIPTION = (
    f"Observațiile cu același identificator GDACS (eventid) sau care se suprapun "
    f"într-un interval de cel mult {GROUPING_GAP_DAYS} zile și au geometrii care se "
    f"intersectează sunt grupate într-un singur eveniment de inundație."
)

DISCLAIMER_TEXT = (
    "Poligoanele GDACS reprezintă zone regionale estimate ale inundației. "
    "Intersecția cu zona selectată indică un eveniment istoric în regiune, "
    "nu o dovadă confirmată că o anumită proprietate a fost inundată."
)


def _parse_iso_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).date()
    except ValueError:
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            return None


def _extract_aoi_geometry(aoi_geojson: dict[str, Any]):
    """Accept a GeoJSON Geometry, Feature, or FeatureCollection and return a Shapely geometry."""
    gtype = aoi_geojson.get("type")
    if gtype == "FeatureCollection":
        geoms = [shape(f["geometry"]) for f in aoi_geojson.get("features", []) if f.get("geometry")]
        if not geoms:
            raise ValueError("AOI FeatureCollection contains no geometries.")
        return unary_union(geoms)
    if gtype == "Feature":
        return shape(aoi_geojson["geometry"])
    return shape(aoi_geojson)


def _fetch_json(url: str, timeout: int = 15) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "FloodLens/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))

def _resolve_country_name(aoi_geom) -> str | None:
    """Reverse-geocode the AOI centroid to an English country name for GDACS filtering."""
    centroid = aoi_geom.centroid
    params = urllib.parse.urlencode({
        "format": "json",
        "lat": f"{centroid.y:.5f}",
        "lon": f"{centroid.x:.5f}",
        "zoom": 3,
    })
    url = f"https://nominatim.openstreetmap.org/reverse?{params}"
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "FloodLens/1.0", "Accept-Language": "en"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return (data.get("address") or {}).get("country")
    except Exception:
        return None
    
def fetch_gdacs_flood_candidates(
    from_date: date,
    to_date: date,
    country: str | None = None,
) -> list[dict[str, Any]]:
    query = {
        "eventlist": "FL",
        "fromDate": from_date.isoformat(),
        "toDate": to_date.isoformat(),
        "alertlevel": "Green;Orange;Red",
    }
    if country:
        query["country"] = country
    url = f"{GDACS_SEARCH_URL}?{urllib.parse.urlencode(query)}"
    data = _fetch_json(url)
    return data.get("features", [])


def fetch_gdacs_affected_geometry(geometry_url: str) -> dict[str, Any] | None:
    if not geometry_url:
        return None
    try:
        fc = _fetch_json(geometry_url)
    except Exception:
        return None

    features = fc.get("features", [])
    # Prefer Poly_Affected; fall back to any Polygon/MultiPolygon
    for feat in features:
        props = feat.get("properties") or {}
        geom = feat.get("geometry")
        if props.get("Class") == "Poly_Affected" and geom:
            return geom
    for feat in features:
        geom = feat.get("geometry")
        if geom and geom.get("type") in ("Polygon", "MultiPolygon"):
            return geom
    return None


def _alert_rank(level: str | None) -> int:
    return {"Red": 3, "Orange": 2, "Green": 1}.get(level or "", 0)


def group_historical_observations(
    observations: list[dict[str, Any]],
    gap_days: int = GROUPING_GAP_DAYS,
) -> list[dict[str, Any]]:
    """
    Group raw observations belonging to the same flood event.
    Rule: same event_id, OR date intervals within `gap_days` with intersecting geometries.
    """
    if not observations:
        return []

    sorted_obs = sorted(
        observations,
        key=lambda o: (o.get("from_date") or "9999-12-31", str(o.get("raw_event_id") or "")),
    )

    groups: list[dict[str, Any]] = []

    for obs in sorted_obs:
        obs_start = _parse_iso_date(obs.get("from_date"))
        obs_end = _parse_iso_date(obs.get("to_date")) or obs_start
        obs_geom = shape(obs["geometry"]) if obs.get("geometry") else None

        matched_group = None
        for grp in groups:
            same_id = (
                obs.get("raw_event_id") is not None
                and obs.get("raw_event_id") in grp["_raw_event_ids"]
            )
            if same_id:
                matched_group = grp
                break

            if obs_start and grp["_end_date"] and grp["_start_date"]:
                dates_close = (
                    obs_start <= grp["_end_date"] + timedelta(days=gap_days)
                    and (obs_end or obs_start) >= grp["_start_date"] - timedelta(days=gap_days)
                )
                geoms_overlap = (
                    obs_geom is not None
                    and grp["_geom"] is not None
                    and obs_geom.intersects(grp["_geom"])
                )
                if dates_close and geoms_overlap:
                    matched_group = grp
                    break

        if matched_group is None:
            groups.append({
                "id": f"gdacs-FL-{obs.get('raw_event_id', len(groups) + 1)}",
                "title": obs.get("title") or "Inundație (GDACS)",
                "from_date": obs_start.isoformat() if obs_start else None,
                "to_date": obs_end.isoformat() if obs_end else None,
                "source": obs.get("source") or "GDACS",
                "reference_url": obs.get("reference_url"),
                "alert_level": obs.get("alert_level"),
                "observation_count": 1,
                "observation_ids": [obs["observation_id"]],
                "association_method": obs.get("association_method") or "polygon_intersection",
                "_raw_event_ids": {obs.get("raw_event_id")},
                "_start_date": obs_start,
                "_end_date": obs_end,
                "_geom": obs_geom,
            })
        else:
            matched_group["observation_count"] += 1
            if obs["observation_id"] not in matched_group["observation_ids"]:
                matched_group["observation_ids"].append(obs["observation_id"])
            matched_group["_raw_event_ids"].add(obs.get("raw_event_id"))

            if obs_start and (not matched_group["_start_date"] or obs_start < matched_group["_start_date"]):
                matched_group["_start_date"] = obs_start
                matched_group["from_date"] = obs_start.isoformat()
            if obs_end and (not matched_group["_end_date"] or obs_end > matched_group["_end_date"]):
                matched_group["_end_date"] = obs_end
                matched_group["to_date"] = obs_end.isoformat()

            if _alert_rank(obs.get("alert_level")) > _alert_rank(matched_group.get("alert_level")):
                matched_group["alert_level"] = obs.get("alert_level")

            if obs_geom is not None:
                matched_group["_geom"] = (
                    unary_union([matched_group["_geom"], obs_geom])
                    if matched_group["_geom"] is not None
                    else obs_geom
                )

    results = []
    for grp in groups:
        geom_obj = grp.pop("_geom")
        grp.pop("_raw_event_ids")
        grp.pop("_start_date")
        grp.pop("_end_date")
        grp["geometry"] = mapping(geom_obj) if geom_obj is not None else None
        results.append(grp)

    # Most recent first
    results.sort(key=lambda e: e.get("from_date") or "", reverse=True)
    return results


def get_flood_history(
    aoi_geojson: dict[str, Any],
    from_date: date,
    to_date: date,
    fetch_candidates_fn=fetch_gdacs_flood_candidates,
    fetch_geometry_fn=fetch_gdacs_affected_geometry,
) -> dict[str, Any]:
    """Query historical flood events intersecting `aoi_geojson` within [from_date, to_date]."""
    aoi_geom = _extract_aoi_geometry(aoi_geojson)
    aoi_search_zone = aoi_geom.buffer(CANDIDATE_BUFFER_DEG)

    country = _resolve_country_name(aoi_geom) if fetch_candidates_fn is fetch_gdacs_flood_candidates else None
    raw_features = (
        fetch_candidates_fn(from_date, to_date, country=country)
        if country
        else fetch_candidates_fn(from_date, to_date)
    )
    matched_observations: list[dict[str, Any]] = []
    candidates = []
    for feat in raw_features:
        props = feat.get("properties") or {}
        centroid_geojson = feat.get("geometry")

        if not country and centroid_geojson:
            try:
                if not aoi_search_zone.intersects(shape(centroid_geojson)):
                    continue
            except Exception:
                pass

        geom_url = (props.get("url") or {}).get("geometry", "")
        if geom_url:
            candidates.append((feat, geom_url))

    with ThreadPoolExecutor(max_workers=8) as pool:
        geometries = list(pool.map(lambda c: fetch_geometry_fn(c[1]), candidates))

    for (feat, _), poly_geojson in zip(candidates, geometries):
        if not poly_geojson:
            continue
        try:
            poly_geom = shape(poly_geojson)
        except Exception:
            continue
        if not aoi_geom.intersects(poly_geom):
            continue

        props = feat.get("properties") or {}
        urls = props.get("url") or {}
        sub_source = props.get("source")
        source_label = f"GDACS ({sub_source})" if sub_source else "GDACS"
        event_id = props.get("eventid")
        episode_id = props.get("episodeid")

        matched_observations.append({
            "raw_event_id": event_id,
            "observation_id": f"gdacs-{event_id}-ep{episode_id}",
            "title": props.get("name") or props.get("description") or "Inundație (GDACS)",
            "from_date": props.get("fromdate"),
            "to_date": props.get("todate"),
            "source": source_label,
            "reference_url": urls.get("report"),
            "alert_level": props.get("alertlevel"),
            "association_method": "Intersecție poligon GDACS (Poly_Affected) cu zona evenimentului",
            "geometry": poly_geojson,
        })

    grouped = group_historical_observations(matched_observations)

    if not grouped:
        message = "Niciun eveniment identificat în datele consultate."
    else:
        message = f"{len(grouped)} eveniment(e) istoric(e) identificate în sursa GDACS."

    return {
        "source": "GDACS (Global Disaster Alert and Coordination System)",
        "searched_period": {
            "from_date": from_date.isoformat(),
            "to_date": to_date.isoformat(),
        },
        "covered_period": {
            "from_date": from_date.isoformat(),
            "to_date": to_date.isoformat(),
        },
        "event_count": len(grouped),
        "message": message,
        "grouping_rule": GROUPING_RULE_DESCRIPTION,
        "disclaimer": DISCLAIMER_TEXT,
        "events": grouped,
    }