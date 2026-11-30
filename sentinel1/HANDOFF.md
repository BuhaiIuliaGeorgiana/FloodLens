# Sentinel-1 handoff — version 0.4.0

## Responsibility

`process_sentinel1(event, output_dir)` searches, processes and writes **local files**.
It returns a JSON-serializable dictionary. It does not authenticate interactively,
schedule jobs, upload files, update Supabase or calculate exposure. EMS is optional
external reference data; it is never required by this function.

This is a feature-complete research prototype for integration, not an accuracy-
validated flood or building-damage product. Missing safeguards remain visible.

## Install and call

From the repository root, using Python 3.11 or newer (locally tested on 3.12):

```powershell
.\.venv\Scripts\python.exe -m pip install -r .\sentinel1\requirements-demo.txt
.\.venv\Scripts\python.exe -m pytest .\sentinel1\tests -q
```

The demo requirements include the pipeline dependencies and Streamlit. A worker
without the form can install `sentinel1/requirements.txt` instead.

The Earth Engine project must be enabled/registered and accessible to the calling
account. Authenticate once with the same Python environment if necessary:

```powershell
.\.venv\Scripts\python.exe -c "import ee; ee.Authenticate()"
```

```python
import json
import os
from pathlib import Path
import ee
from sentinel1 import process_sentinel1

# Initializam contul o singura data, in procesul Python.
ee.Initialize(project=os.environ["EE_PROJECT"])

# In aplicatie, event vine din formular si baza de date.
event = json.loads(Path("sentinel1/examples/valencia.json").read_text())
result = process_sentinel1(event, "outputs/sentinel1")
print(result["status"], result["reason"])
```

Set `EE_PROJECT` to your actual Cloud project. The examples are test inputs only;
the processing function contains no Pechea/Valencia coordinates or fixed event dates.

## Input contract

| Key | Meaning |
|---|---|
| `event_id` | Application event identifier, nonempty string |
| `aoi` | Valid GeoJSON Polygon; EPSG:4326, longitude then latitude |
| `baseline_start` | Start of baseline search, inclusive |
| `event_start` | Baseline end exclusive; event search start inclusive |
| `search_end` | Event search end, exclusive; advance for ongoing events |
| `grid` | Projected CRS in metres, `resolution: 10`, shared `origin: [x,y]` |
| `sentinel1` | Optional processing settings; see README and examples |

Dates use UTC; date-only strings mean midnight UTC. Baseline observations must be
strictly before `event_start`. No after-event image is needed. Each acquisition is
processed separately against comparable baseline acquisitions. Large AOIs/buffers
are rejected at `max_pixels`; partition them in the caller if needed.

## Consume results

For each `result["observations"]`, preserve:

- `observation_id`, `acquired_at`, scene IDs and baseline scene IDs.
- `status`, `reason`, `quality`, `band_results` and `band_comparison`.
- Each layer's `layer_type`, `format`, `band` (when present), `primary`, bounds,
  CRS, reference year (when present), and `local_path`.

Select layers by `(observation_id, layer_type, format, band)`, not list position.
`primary=true` selects the original single-band products. Shared water-reference
files may appear in multiple observations; deduplicate uploads by local path.
Do not overwrite different processing runs: retain the run manifest/version/settings.

| Status | Application behaviour |
|---|---|
| `ready` | Outputs produced without the tracked completeness issues; not proof of accuracy |
| `partial` | Some outputs exist with limitations; show reasons and per-band coverage |
| `waiting_for_data` | No usable comparison for this event/observation; never label “no flood” |
| `failed` | Processing/access error; surface reason and allow retry |

Check observation status as well as top-level status. One observation may fail while
others succeed. If `quality.meets_min_coverage` is false, avoid AOI-wide conclusions.
It can be true for a secondary band and false for the primary; inspect `band_results`.

## Map and analysis products

| Product | Use |
|---|---|
| `satellite_image` PNG | Radar web preview, VV or VH |
| `flood_extent` GeoJSON | Potential flooding for the selected band |
| `valid_coverage` GeoJSON | Where that band's analysis is valid |
| `flood_mask` GeoTIFF | Analysis: 0 no detection, 1 potential flood, 255 unknown/excluded |
| `flood_mask_raw` GeoTIFF | Before patch removal; after optional speckle filtering |
| `quality_flags` GeoTIFF | Bit flags explaining exclusions and interpretation limitations |
| `polarization_comparison` GeoTIFF | VV-only, VH-only and both-band detections |
| `flood_extent_agreement` GeoJSON | Intersection of cleaned VV/VH detections within common valid coverage |
| `landcover_limitations` | Historical urban/vegetation context, not flood evidence |
| `water_reference`, `water_reference_source` | Historical screening classes and their source |

GeoJSON and all `bounds` use EPSG:4326. Analytical TIFFs use the event grid.
PNG previews represent EPSG:3857 for a standard Leaflet map. Convert bounds
`[west,south,east,north]` to Leaflet `[[south,west],[north,east]]`.
GeoTIFFs are analysis/download files, not PNG ImageOverlay URLs.

Keep `valid_coverage` when computing exposure: outside it is unknown, not safe.
Land-cover context flags do not force urban/vegetated pixels to dry. Band agreement
is not a confidence or accuracy estimate. 10 m spacing is not 10 m effective radar
resolution. Detected area is potentially flooded area, not confirmed damage.

## Water fallback and remaining limitations

The pipeline tries the preceding complete JRC reference year, capped at 2021.
Missing yearly classes can use monthly observations from the same year, but only
if all 12 months have valid classifications. This is an explicitly recorded proxy,
not a replacement claim for the official annual product. Missing values after both
sources remain unscreened under `partial`, or excluded under `strict`.

`water_diagnostics.json` records native and output-grid histograms, errors, coverage,
and fallback usage. Provenance raster class 2 and quality bit 16384 mark the proxy.
Old references can miss new permanent water. No radar shadow mask is generated;
without a supplied observation-specific mask the output stays partial. Slope is
derived from a surface model and can exclude buildings/vegetation as well as hills.

## Local acceptance and live check

85 local tests passed, including actual file exports and two Streamlit interaction
tests with mocked satellite access. They do not establish detection accuracy.

Run one live example with the user's existing login:

```powershell
.\.venv\Scripts\python.exe -m sentinel1.run --event .\sentinel1\examples\valencia.json --output .\outputs\sentinel1_final --project floodlens-b7eb1
```

Confirm version `0.4.0`, inspect `manifest.json` and `water_diagnostics.json`, and
check layer files exist. The new monthly fallback still needs this live check;
credentials were not available in the development environment. Incomplete source
coverage may legitimately remain partial after the run.

For the local demonstration:

```powershell
.\.venv\Scripts\python.exe -m streamlit run .\sentinel1\demo_app.py --server.address 127.0.0.1
```

Keep source, tests and documentation in Git. Keep generated `outputs/`, credentials,
virtual environments and temporary validation files out of the commit. The existing
Supabase `available/unavailable` constraint is not the processing-status contract;
the integrator must preserve `partial` and its quality metadata separately.
