# LA Transit Live — Greater Los Angeles Multimodal Transit Map & Schedules

An open-source, **100% GitHub-hosted** real-time public transportation aggregator for Greater Los Angeles. Built with **React + TypeScript + MapLibre GL JS** and a zero-server **GitHub Actions** ingestion pipeline that refreshes live vehicle, bike share, and scooter snapshots every **~7 minutes** alongside nightly static GTFS schedule builds.

## Coverage Across All Public Modes

| Mode | Providers Included | Data Type |
| --- | --- | --- |
| **Rail** | LA Metro Rail (A, B, C, D, E, K Lines), Metrolink (8 lines), Amtrak Pacific Surfliner / Long-Distance | GTFS Static + GTFS-RT + Amtraker v3 Live |
| **Bus & BRT** | LA Metro Bus (Local/Rapid/G & J BRT), Santa Monica Big Blue Bus, LADOT (DASH & Commuter Express), Foothill Transit (incl. Silver Streak), Long Beach Transit, Culver CityBus, Pasadena Transit, Norwalk Transit, OC Bus (OCTA), Montebello Bus Lines, Torrance Transit, GTrans (Gardena), Glendale Beeline, BurbankBus, Santa Clarita Transit, AVTA, Beach Cities Transit, LAX FlyAway | GTFS Static + GTFS-RT + Curated Rider Info |
| **Bike Share** | Metro Bike Share (Classic + E-Bikes + Live Docks) | Open GBFS Live |
| **Scooters & Dockless E-Bikes** | Bird, Lime, Veo, Spin (LADOT & Santa Monica permitted) | Open GBFS Live |
| **Ferries & Water Taxi** | Catalina Express (Long Beach, San Pedro, Avalon), Long Beach AquaLink & AquaBus | Terminal Landmarks + Schedules + Fares |
| **Funicular** | Angels Flight Railway (DTLA Bunker Hill) | Landmarks + Continuous Schedule + TAP Discount |
| **Microtransit** | LA Metro Micro (All 8 LA County on-demand zones) | Zone Hubs + Operating Hours + Fares |

## Architecture (100% GitHub-Hosted, Zero Repo Bloat)

1. **GitHub Pages (`deploy-pages.yml`)** serves the static MapLibre GL JS web app from `main`.
2. **7-Minute Live Snapshot (`refresh-live.yml`)** runs on cron `0,7,14,21,28,35,42,49,56 * * * *`, polls all GTFS-RT, GBFS, and Amtraker feeds concurrently, and force-pushes a **single-commit orphan `live-data` branch** (`live.json` + `live-status.json`). Keeping `live-data` as an orphan branch prevents git history bloat while keeping `main` clean.
3. **Nightly Schedule Rebuild (`refresh-schedules.yml`)** downloads static GTFS zips across LA County, builds simplified route GeoJSON polylines, stop directories, and Weekday/Saturday/Sunday departure timetables, and publishes them to `live-data`.
4. **Hybrid Frontend Refresh (`src/data/dataClient.ts`)** automatically detects `<owner>.github.io/<repo>` and fetches fresh snapshots from `https://raw.githubusercontent.com/<owner>/<repo>/live-data/` every 7 minutes (with fallback to `./data/`), plus an optional **60-second Direct Browser Live Boost** for CORS-open GBFS & Amtrak feeds.

## Local Development

```bash
npm install

# 1. Build static GTFS schedules, route polylines, and stops into public/data/schedules/
npm run ingest:schedules

# 2. Pull a live vehicle, bike share, scooter, and alert snapshot into public/data/live.json
npm run ingest:live

# 3. Start the interactive map
npm run dev
```

You can also probe all configured agency endpoints at any time:

```bash
npm run probe:feeds
```

## Publishing to GitHub

1. Create a new GitHub repository (e.g. `la-transit-map`) and push `main`:
   ```bash
   git remote add origin https://github.com/<your-username>/la-transit-map.git
   git push -u origin main
   ```
2. In your GitHub repo settings:
   - Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
   - Go to **Actions** and manually trigger **Rebuild LA Transit GTFS Schedules (Nightly)** once to bootstrap the `live-data` branch immediately.
3. *(Optional)* Unlock API-keyed real-time GPS for LA Metro Rail/Bus, Culver CityBus, and Metrolink by adding these secrets under **Settings → Secrets and variables → Actions**:
   - `SWIFTLY_API_KEY` — Free developer key from LA Metro / Swiftly
   - `METROLINK_API_KEY` — Free GTFS-RT key from [Metrolink GTFS-RT Portal](https://metrolinktrains.com/about/gtfs/gtfs-rt-access/)

All zero-key public feeds (Amtrak, Santa Monica Big Blue Bus, Foothill Transit, Long Beach Transit, Pasadena Transit, Norwalk Transit, OCTA, Metro Bike Share, Bird/Lime/Veo/Spin GBFS, plus LA Metro & Metrolink static GTFS schedules and route shapes) work out of the box with no API keys required.

## Adding More Agencies

Add an entry to [`src/shared/agencies.ts`](src/shared/agencies.ts) with its GTFS static/RT or GBFS URLs, fare details, and operating hours — both the ingestion pipeline and UI automatically pick it up.
