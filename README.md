# FloodLens

FloodLens is a web application for insurance brokers and assessors working after a flood. A broker selects an area and dates, reviews satellite observations, and checks which client properties overlap the detected water. Each property can have an event-specific case file with maps, field photos, notes and a downloadable PDF.

Developed for the **ROSPIN Satellite Data Processing Masterclass**. The interface is in Romanian.

**[Open FloodLens](https://floodlens.floodlensapp.workers.dev/) · [Explore the public Pechea event](https://floodlens.floodlensapp.workers.dev/demo)**

## Using the application

**Public access.** Open the Pechea, Galați event to explore an already processed flood from September 2024. The homepage slider compares the Sentinel-2 water index on 24 August with observations on 18 or 23 September.

**Company workspace.** Sign in, then create or join your company. The main workflow is:

1. **Add your portfolio.** Under Clients, enter a client and their properties or import an Excel portfolio. Check the import preview for duplicates and incomplete addresses. For farmland, draw the parcel boundary so the analysis can measure hectares across the property.
2. **Create an event.** Choose the flood dates and mark the area on the map. Start the analysis and follow its processing log. A partial run can still contain usable observations. Open the source details to see which products are available.
3. **Explore a date.** Select a day to display its available flood detections. Use the layer controls for radar, natural-colour imagery, water indices and coverage. Where suitable images exist, use the comparison slider to inspect the same location across two acquisitions.
4. **Check a property.** Select a client property in the event area to zoom to it. Review the observation time, detected water and area with insufficient coverage. Daily totals combine valid detections from the selected day and count overlapping water once.
5. **Document the follow-up.** Open a dossier for that event, client and property. Attach field photos, add observations and export a PDF. Use **Dosare** in the company navigation to find the file again.

## Reading the map

| Layer | What it tells you |
|---|---|
| Sentinel-1 radar | Where radar observations indicate possible flooding, including during cloudy conditions. Terrain, vegetation and buildings can affect interpretation. |
| Sentinel-2 imagery and water indices | How the scene looks in natural colour and where NDWI or MNDWI highlights water. Compare acquisition dates to distinguish changes from persistent water. |
| Valid coverage | Which areas the analysis could assess. An area outside valid coverage remains unknown. |
| Estimated water depth | A modelled depth derived from a flood mask and elevation data. Check the source observation and date before comparing estimates. |
| Roads and buildings | Which mapped features intersect the analyzed area or detected water when infrastructure data is available. Road passability and structural damage require field confirmation. |

## Run locally

The app has three services: a React/Vite frontend, a Python/FastAPI processing API and a Supabase project for authentication, PostgreSQL and file storage. New satellite processing also requires Google Earth Engine access. The commands below use PowerShell and start from the repository root.

### 1. Connect the services

Use a development Supabase project with the FloodLens base schema. **The numbered migrations assume existing tables such as `public.flood_events` and `public.event_layers`.** For a new environment, obtain the base schema or a development database dump from the project maintainer, then apply outstanding [migrations](supabase/migrations/) in numerical order. The hosted demo is the easiest way to explore the app without configuring these services.

Copy the API configuration template:

```powershell
Copy-Item backend/.env.example backend/.env
```

Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STORAGE_BUCKET` and `EE_PROJECT` in `backend/.env`. Use a bucket provisioned for the project. Set `FRONTEND_ORIGIN=http://localhost:5173`. For satellite processing, configure Google Application Default Credentials for an identity with Earth Engine access to the selected project. Keep the Supabase service-role key and Google credentials on the backend.

Create `frontend/.env.local` with the public configuration:

```dotenv
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
VITE_PIPELINE_URL=http://localhost:8000
```

### 2. Start the API

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt -r sentinel1/requirements.txt -r pipelines/osm/requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000
```

Open [the health endpoint](http://localhost:8000/health) to check that the API started, or [the API documentation](http://localhost:8000/docs) to inspect its endpoints. A healthy API can still report a source-specific error when a processing job runs.

### 3. Start the web app

In a second terminal, with a Node.js version supported by the installed Vite release and npm available:

```powershell
cd frontend
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). To verify the frontend production build, run `npm run build` from the same directory.

## Check the exposure calculation

From `frontend/`, run:

```powershell
node --test tests/dailyFlood.test.mjs tests/propertyBoundary.test.mjs
```

These tests cover combining Sentinel-1 and Sentinel-2 detections, avoiding double counting, and handling incomplete coverage and parcel boundaries. They run without cloud credentials.

## Project structure

| Directory | Contents |
|---|---|
| [frontend/](frontend/) | React, Vite and Leaflet. Maps, company workspace, client portfolios and PDF reports. |
| [backend/](backend/) | FastAPI endpoints, processing orchestration, run logs and exports. |
| [sentinel1/](sentinel1/README.md) and [sentinel2/](sentinel2/README.md) | Radar and optical processing pipelines and their documentation. |
| [water_depth/](water_depth/) and [pipelines/osm/](pipelines/osm/README.md) | Depth estimates and OpenStreetMap infrastructure analysis. |
| [supabase/](supabase/) | Database migrations and access-policy tests. |

Project code is distributed under the [MIT license](LICENSE).
