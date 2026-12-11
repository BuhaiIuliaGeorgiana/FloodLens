# FloodLens

**After a flood, which client should a broker call first?**

A flood map can show water near a village. A broker needs to know whether that water reached a client’s land, when a satellite saw it, and how much of the parcel the satellite could actually observe. FloodLens brings those answers together in a dated case file that a field assessor can check.

Built by a five-person team for the **ROSPIN Satellite Data Processing Masterclass 2026**. Our demonstration follows the September 2024 flood in Pechea, Galați County, Romania.

**[Explore the public Pechea map](https://floodlens.floodlensapp.workers.dev/demo)** · **[Compare the satellite observations](https://floodlens.floodlensapp.workers.dev/#comparatie)**

## See the change in Pechea

| Before · 24 August 2024 | During · 18 September 2024 | After · 23 September 2024 |
|:---:|:---:|:---:|
| ![Sentinel-2 water index over Pechea on 24 August](frontend/src/assets/landing/before.webp) | ![Sentinel-2 water index over the same area on 18 September](frontend/src/assets/landing/during.webp) | ![Sentinel-2 water index over the same area on 23 September](frontend/src/assets/landing/after.webp) |

These are Sentinel-2 water-index images of the same area. Follow a field beside the river across the three dates. The Modified Normalized Difference Water Index (MNDWI) uses green and shortwave infrared observations to highlight surface water. A river can score highly on all three dates. Comparing it with the surrounding fields helps distinguish persistent water from a possible change in flood extent.

## Follow one case in two minutes

| Time | What to look for |
|---|---|
| **0:00–0:20 · Set up the event** | In the broker workspace, start with a portfolio of clients and properties, which can be imported from Excel. Choose an area and date range for an event. The public demo opens an already processed example. |
| **0:20–1:20 · Read the map** | Compare the optical acquisitions, then select an observation day on the event map. FloodLens combines valid detections available for that UTC day. Dates and sources stay visible so a radar pass on 14 September can be distinguished from an optical image on 18 September. |
| **1:20–1:30 · Select a parcel** | Open a client property in the event area. Read the hectares with detected water alongside the valid coverage. An address point alone cannot describe the extent of a farm. |
| **1:30–2:00 · Open the case file** | In the authenticated workspace, open the dossier for that event and property. Add a field note or photo, then review the PDF with the dated observations, maps and coverage limitations. |

## Why insurance teams asked for this

In our outreach, a Romanian broker described two time-consuming tasks after a flood: finding affected clients when many notifications arrive at once, and documenting whether a property lay within the affected area on the relevant date. A second respondent emphasized before-and-after imagery and how quickly flood conditions can change. Those conversations shaped three product decisions: **search by property, retain the acquisition time, and carry the evidence into the case file**.

## How FloodLens calculates exposure

1. **Observe.** Sentinel-1 radar provides observations through cloud cover. Sentinel-2 supplies natural-colour imagery and optical water indices where pixels are usable. Terrain and OpenStreetMap layers add context when available.
2. **Combine by day.** Each acquisition’s water detections are clipped to its own valid coverage before eligible observations are combined. Where two satellites detect water on the same patch of land, the overlap counts once.
3. **Intersect with the property.** FloodLens measures the overlap with the parcel boundary. It keeps detected water, validly observed land without a detection, and land with insufficient coverage distinguishable.
4. **Preserve the evidence.** The dossier keeps the observation date, source, limitations and field notes together. A specialist can use them to plan an inspection and establish what happened on the ground.

**Why coverage matters:** On an illustrative 10-hectare parcel, suppose the satellite observed 6 hectares and detected water on 2. The result is **2 ha with detected water, 4 ha observed without a detection, and 4 ha unknown**. That last figure changes what a broker can responsibly tell the client.

## Inspect the implementation

| Component | Where to look |
|---|---|
| Satellite processing | [Sentinel-1 pipeline](sentinel1/README.md) · [Sentinel-2 pipeline](sentinel2/README.md) |
| Event orchestration and exports | [Python backend](backend/) · [OSM processing](pipelines/osm/README.md) |
| Parcel analysis and reporting | [Frontend analysis utilities](frontend/src/utils/) · [Report tests](frontend/tests/caseReport.test.mjs) |
| Accounts, portfolios and dossiers | [Supabase migrations](supabase/migrations/) |

To check two of the central claims locally, run these commands from the repository root with Node.js and npm installed:

```sh
cd frontend
npm ci
node --test tests/dailyFlood.test.mjs tests/propertyBoundary.test.mjs
```

These tests exercise overlapping radar and optical detections, duplicate coverage, parcel boundaries, holes and missing observations. They run locally without satellite-service credentials. The separate pipeline guides above cover processing new imagery.

## What comes next

Our proposed pilot pairs the team with an insurer or brokerage. We would compare parcel detections with field reports, measure how long it takes to identify the first clients to contact, and record cases where missing coverage changes the decision. Those measurements will tell us where FloodLens saves time and where assessors still need better evidence.

[MIT license for the project code](LICENSE)
