"""Small AOI Overpass fallback; reconstruct ways and multipolygon buildings with GDAL."""
import logging
import os
import time
from urllib.parse import urlsplit
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

import pyogrio
import requests

from .geo_utils import OsmDataError, clean


class OversizedQuery(OsmDataError):
    pass


def _download_once(bbox, path, endpoint, kind):
    west, south, east, north = bbox
    bounds = f"{south},{west},{north},{east}"
    selection = (f'way["highway"]({bounds});' if kind == "roads" else
                 f'way["building"]({bounds});relation["type"="multipolygon"]["building"]({bounds});')
    query = f'[out:xml][timeout:25];({selection});(._;>>;);out body;'
    with requests.post(endpoint, data={"data": query},
                       headers={"User-Agent": "FloodLens/1.0 OSM event layers"},
                       timeout=(5, 35), stream=True) as response:
        response.raise_for_status()
        with path.open("wb") as target:
            for chunk in response.iter_content(65536):
                if target.tell() + len(chunk) > 24 * 1024 * 1024:
                    raise OversizedQuery("Zona cere prea multe date OSM. Alege o zonă mai mică sau configurează extractul local.")
                target.write(chunk)
    # Overpass can report a timeout inside a 200 response.
    root = None
    for event, elem in ElementTree.iterparse(path, events=("start", "end")):
        if root is None:
            root = elem
            if root.tag != "osm":
                raise OsmDataError("Răspuns Overpass invalid.")
        if event == "end":
            if elem.tag == "remark":
                raise OsmDataError(f"Overpass: {elem.text or 'răspuns incomplet'}")
            if elem.tag in {"node", "way", "relation"}:
                root.clear()


def _download(bbox, path, kind):
    defaults = "https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter"
    endpoints = list(dict.fromkeys(url.strip() for url in os.getenv("OSM_OVERPASS_URLS", defaults).split(",") if url.strip()))
    if not endpoints:
        raise OsmDataError("Nicio instanță Overpass configurată.")
    failures = []
    for attempt, endpoint in enumerate((endpoints * 2)[:3]):
        if attempt:
            time.sleep(2 ** (attempt - 1))
        host = urlsplit(endpoint).hostname
        if not host or urlsplit(endpoint).scheme != "https":
            raise OsmDataError("OSM_OVERPASS_URLS trebuie să conțină adrese HTTPS.")
        try:
            _download_once(bbox, path, endpoint, kind)
            logging.info("OSM download complete: %s", host)
            return
        except OversizedQuery:
            raise
        except requests.HTTPError as error:
            status = error.response.status_code
            if status == 413:
                raise OversizedQuery("Cererea Overpass este prea mare.") from error
            if status < 500 and status not in (408, 429):
                raise
            reason = f"HTTP {status}"
        except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError, ElementTree.ParseError, OsmDataError) as error:
            reason = str(error)[:160] if isinstance(error, OsmDataError) else type(error).__name__
        failures.append(f"{host}: {reason}")
        logging.warning("OSM connection failed: %s (%s)", host, reason)
    raise OsmDataError("Sursele Overpass nu au răspuns: " + ", ".join(failures))


def _features(bbox, kind):
    with TemporaryDirectory() as folder:
        path = Path(folder) / "event.osm"
        _download(bbox, path, kind)
        if kind == "roads":
            frame = pyogrio.read_dataframe(path, layer="lines", where="highway IS NOT NULL",
                       columns=["osm_id", "name", "highway"]).rename(columns={"highway": "fclass"})
        else:
            frame = pyogrio.read_dataframe(path, layer="multipolygons",
                       where="building IS NOT NULL AND building <> 'no'", columns=["osm_id", "osm_way_id", "name", "building"])
    return clean(frame) if len(frame) else frame

def online_features(bbox, kind):
    try:
        return _features(bbox, kind)
    except OversizedQuery:
        import pandas as pd
        west, south, east, north = bbox
        mid_x, mid_y = (west + east) / 2, (south + north) / 2
        tiles = [(x0, y0, x1, y1) for x0, x1 in ((west, mid_x), (mid_x, east))
                 for y0, y1 in ((south, mid_y), (mid_y, north))]
        # Each query returns whole OSM objects. A shared way/relation can cross tiles.
        parts = [_features(tile, kind) for tile in tiles]
        keys = ["osm_id"] if kind == "roads" else ["osm_id", "osm_way_id"]
        return pd.concat(parts, ignore_index=True).drop_duplicates(keys)
