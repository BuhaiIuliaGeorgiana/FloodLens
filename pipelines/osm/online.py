"""Small AOI Overpass fallback; reconstruct ways and multipolygon buildings with GDAL."""
import logging
import os
from urllib.parse import urlsplit
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

import pyogrio
import requests

from .geo_utils import OsmDataError, clean


def _download_once(bbox, path, endpoint):
    west, south, east, north = bbox
    bounds = f"{south},{west},{north},{east}"
    query = (f'[out:xml][timeout:45];(way["highway"]({bounds});way["building"]({bounds});'
             f'relation["type"="multipolygon"]["building"]({bounds}););(._;>>;);out body;')
    with requests.post(endpoint, data={"data": query},
                       headers={"User-Agent": "FloodLens/1.0 OSM event layers"},
                       timeout=(10, 65), stream=True) as response:
        response.raise_for_status()
        with path.open("wb") as target:
            for chunk in response.iter_content(65536):
                if target.tell() + len(chunk) > 24 * 1024 * 1024:
                    raise OsmDataError("Zona cere prea multe date OSM. Alege o zonă mai mică sau configurează extractul local.")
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


def _download(bbox, path):
    defaults = "https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter"
    endpoints = list(dict.fromkeys(url.strip() for url in os.getenv("OSM_OVERPASS_URLS", defaults).split(",") if url.strip()))
    if not endpoints:
        raise OsmDataError("Nicio instanță Overpass configurată.")
    failures = []
    for endpoint in endpoints:
        host = urlsplit(endpoint).hostname
        if not host or urlsplit(endpoint).scheme != "https":
            raise OsmDataError("OSM_OVERPASS_URLS trebuie să conțină adrese HTTPS.")
        try:
            _download_once(bbox, path, endpoint)
            logging.info("OSM download complete: %s", host)
            return
        except requests.HTTPError as error:
            status = error.response.status_code
            if status < 500 and status not in (408, 429):
                raise
            reason = f"HTTP {status}"
        except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError) as error:
            reason = type(error).__name__
        failures.append(f"{host}: {reason}")
        logging.warning("OSM connection failed: %s (%s)", host, reason)
    raise OsmDataError("Sursele Overpass nu au răspuns: " + ", ".join(failures))


def online_features(bbox):
    with TemporaryDirectory() as folder:
        path = Path(folder) / "event.osm"
        _download(bbox, path)
        roads = pyogrio.read_dataframe(path, layer="lines", where="highway IS NOT NULL",
                                       columns=["osm_id", "name", "highway"]).rename(columns={"highway": "fclass"})
        buildings = pyogrio.read_dataframe(path, layer="multipolygons",
                                            where="building IS NOT NULL AND building <> 'no'",
                                            columns=["name","building"])
    return clean(roads) if len(roads) else roads, clean(buildings) if len(buildings) else buildings
