"""Cautare si descarcare din Earth Engine. Autentificarea se face separat."""
import os
import threading
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
import ee
from affine import Affine
from rasterio.io import MemoryFile
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

COLLECTION = "COPERNICUS/S1_GRD"
WATER_ASSET = "JRC/GSW1_4/YearlyHistory"
MONTHLY_WATER_ASSET = "JRC/GSW1_4/MonthlyHistory"
DEM_ASSET = "COPERNICUS/DEM/GLO30_2024_1"
NODATA = -9999.0
# Dale cerute simultan; Earth Engine limiteaza cererile concurente per proiect, iar 429 se reincearca.
_url_lock = threading.Lock()


def discover(event, dates):
    aoi = ee.Geometry(event["aoi"], proj="EPSG:4326", geodesic=False)
    collection = (ee.ImageCollection(COLLECTION).filterBounds(aoi)
                  .filterDate(dates["baseline_start"], dates["search_end"])
                  .filter(ee.Filter.eq("instrumentMode", "IW"))
                  .filter(ee.Filter.eq("resolution_meters", 10))
                  .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
                  .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VH")))

    def record(image):
        return image.set("record", {
            "asset_id": ee.String(COLLECTION + "/").cat(image.get("system:index")),
            "acquired_at": image.date().format("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "UTC"),
            "mode": image.get("instrumentMode"),
            "relative_orbit": image.get("relativeOrbitNumber_start"),
            "absolute_orbit": image.get("orbitNumber_start"),
            "direction": image.get("orbitProperties_pass"),
            "polarizations": image.get("transmitterReceiverPolarisation"),
            "platform": image.get("platform_number"),
            "datatake": image.get("missionDataTakeID"),
            "slice": image.get("sliceNumber"),
        })

    records = collection.map(record).aggregate_array("record").getInfo()
    from .core import utc
    for item in records:
        if any(item[k] is None for k in item):
            raise ValueError("Scene has missing orbit/slice metadata; cannot compare safely")
        item["acquired_at"] = utc(item["acquired_at"])
    return records


def mosaic(observation, band):
    images = []
    for record in sorted(observation["records"], key=lambda r: r["asset_id"]):
        image = ee.Image(record["asset_id"])
        # Pastram numai pixelii valizi in ambele polarizari si in unghi.
        valid = image.select(["VV", "VH", "angle"]).mask().reduce(ee.Reducer.min())
        images.append(image.select([band, "angle"]).updateMask(valid))
    return ee.ImageCollection.fromImages(images).mosaic()


def build_stack(event, observation, baseline, grid, options):
    band = options["band"]
    # Proiectam fiecare trecere inainte de calculul statisticilor.
    def aligned(obs):
        image = mosaic(obs, band).reproject(crs=grid["crs"], crsTransform=list(grid["transform"])[:6])
        if options["speckle_filter"] == "lee":
            image = lee_filter(image, band, options["lee_window"], options["lee_enl"])
        return image

    old = ee.ImageCollection.fromImages([aligned(obs) for obs in baseline])
    current = aligned(observation)

    def power(image):
        return image.select(band).multiply(np.log(10) / 10).exp().rename("power")

    # Mediana puterii liniare se transforma inapoi in dB.
    before = old.map(power).median().log10().multiply(10).rename("baseline_db")
    count = old.select(band).count().rename("baseline_count")
    old_angle = old.select("angle").median().rename("baseline_angle")
    water = ee.Image.constant(0).rename("water_class")
    # Referinta de apa se descarca separat; o eroare auxiliara nu pierde radarul.
    slope = ee.Image.constant(0).rename("slope")
    if options["use_dem"]:
        dem = ee.ImageCollection(DEM_ASSET).select("DEM").mosaic()
        # Panta se calculeaza la 30 m, nu pe proiectia implicita a mozaicului.
        slope = ee.Terrain.slope(dem.reproject(crs=grid["crs"], scale=30)).rename("slope")
    return (before.addBands(current.select(band).rename("event_db"))
            .addBands(count).addBands(old_angle)
            .addBands(current.select("angle").rename("event_angle"))
            .addBands(water).addBands(slope).toFloat().unmask(NODATA, False))


def lee_filter(image, band, window, enl):
    """Lee simplificat in putere liniara, separat pentru fiecare trecere."""
    power = image.select(band).multiply(np.log(10) / 10).exp()
    kernel = ee.Kernel.square(radius=window // 2, units="pixels", normalize=False)
    mean = power.reduceNeighborhood(ee.Reducer.mean(), kernel, skipMasked=True)
    variance = power.reduceNeighborhood(ee.Reducer.variance(), kernel, skipMasked=True)
    noise = mean.pow(2).divide(enl)
    weight = variance.subtract(noise).divide(variance.max(1e-12)).clamp(0, 1)
    filtered = mean.add(weight.multiply(power.subtract(mean)))
    # Nu completam golurile din imagine cu vecini disponibili.
    db = filtered.max(1e-12).log10().multiply(10).rename(band)
    db = db.unmask(image.select(band)).updateMask(image.select(band).mask())
    return image.addBands(db, overwrite=True)


def download_stack(image, grid, band_count=7, workers=None):
    """Descarcam dale mici pe exact aceeasi grila, mai multe deodata."""
    array = np.full((band_count, grid["height"], grid["width"]), np.nan, dtype="float32")
    retries = Retry(total=3, backoff_factor=1, status_forcelist=[429, 500, 502, 503, 504])
    if workers is None:
        workers = max(1, min(8, int(os.getenv("S1_DOWNLOAD_WORKERS", "2"))))
    local = threading.local()
    sessions = []

    def session():
        # requests.Session nu este sigura intre fire; fiecare fir are sesiunea lui.
        if not hasattr(local, "session"):
            local.session = requests.Session()
            local.session.mount("https://", HTTPAdapter(max_retries=retries))
            sessions.append(local.session)
        return local.session

    def fetch(row, col):
        height = min(512, grid["height"] - row)
        width = min(512, grid["width"] - col)
        affine = Affine(10, 0, grid["transform"].c + col * 10,
                        0, -10, grid["transform"].f - row * 10)
        with _url_lock:
            url = image.getDownloadURL({
                "crs": grid["crs"], "crs_transform": list(affine)[:6],
                "dimensions": [width, height], "format": "GEO_TIFF",
            })
        response = session().get(url, timeout=(30, 180))
        response.raise_for_status()
        with MemoryFile(response.content) as memory, memory.open() as src:
            if (src.count != band_count or src.width != width or src.height != height
                    or src.crs.to_string() != grid["crs"]
                    or not src.transform.almost_equals(affine)):
                raise ValueError("Earth Engine returned an unexpected grid")
            tile = src.read(masked=True).astype("float32").filled(np.nan)
        tile[tile == NODATA] = np.nan
        # Fiecare dala are fereastra ei, deci scrierile nu se suprapun.
        array[:, row:row + height, col:col + width] = tile

    # 512 x 512 x 7 x 4 octeti este sub limita EE de 32 MB.
    tiles = [(row, col) for row in range(0, grid["height"], 512) for col in range(0, grid["width"], 512)]
    try:
        with ThreadPoolExecutor(max_workers=max(1, min(workers, len(tiles)))) as pool:
            for future in [pool.submit(fetch, row, col) for row, col in tiles]:
                future.result()
    finally:
        for item in sessions:
            item.close()
    return array


def yearly_water_image(year):
    return ee.ImageCollection(WATER_ASSET).filter(ee.Filter.eq("year", year)).first().select("waterClass").toFloat()


def monthly_water_counts(year):
    """Numaram luni observate, fara sa transformam lipsa datelor in uscat."""
    images = []
    for month in range(1, 13):
        image = ee.Image(f"{MONTHLY_WATER_ASSET}/{year}_{month:02d}").select("water")
        observed = image.eq(1).Or(image.eq(2)).rename("observed_months")
        wet = image.eq(2).rename("water_months")
        images.append(observed.addBands(wet).unmask(0, False))
    # Reducerile unei colectii trebuie sa pastreze proiectia sursei.
    return ee.ImageCollection.fromImages(images).sum().setDefaultProjection(images[0].projection()).toFloat()


def water_native_diagnostics(image, event, max_pixels):
    region = ee.Geometry(event["aoi"], proj="EPSG:4326", geodesic=False)
    projection = image.select(0).projection()
    return {"projection": projection.getInfo(), "scale_m": 30,
            "class_histograms": image.toFloat().unmask(NODATA, False).reduceRegion(
                reducer=ee.Reducer.frequencyHistogram(), geometry=region,
                crs=projection, scale=30, maxPixels=max_pixels * 2, tileScale=4,
            ).getInfo(), "masked_value": NODATA}


def download_water_reference(event, grid, year, monthly=False):
    image = monthly_water_counts(year) if monthly else yearly_water_image(year)
    # Diagnosticarea nu trebuie sa blocheze descarcarea unei surse disponibile.
    try:
        native = water_native_diagnostics(image, event, grid["width"] * grid["height"])
    except Exception as error:
        native = {"error": f"{type(error).__name__}: {error}"}
    image = image.reproject(crs=grid["crs"], crsTransform=list(grid["transform"])[:6])
    array = download_stack(image.toFloat().unmask(NODATA, False), grid, band_count=2 if monthly else 1)
    return array, native


def landcover_source(event_start):
    """Folosim numai ani completi anteriori evenimentului."""
    year = int(event_start[:4])
    if year >= 2022:
        return {"asset": "ESA/WorldCover/v200", "reference_year": 2021}
    if year == 2021:
        return {"asset": "ESA/WorldCover/v100", "reference_year": 2020}
    return {"asset": None, "reference_year": None}


def download_landcover(source, grid):
    image = ee.ImageCollection(source["asset"]).first().select("Map")
    # Clasele se resampleaza cu vecinul cel mai apropiat, nu prin interpolare.
    image = image.reproject(crs=grid["crs"], crsTransform=list(grid["transform"])[:6])
    return download_stack(image.toFloat().unmask(NODATA, False), grid, band_count=1)[0]
