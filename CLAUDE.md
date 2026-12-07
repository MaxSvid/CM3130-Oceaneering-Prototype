# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

**Story Vision** is a university prototype (CM3130 team project) for comparing two laser-scan surveys of the same place taken on different dates.
Users upload E57 point-cloud scans in the **Survey library**. The **Compare** page then shows:

- the two scans as point clouds in 3D (Before, After, or both overlaid in blue and amber)
- the photos with a swipe slider and outlines around the areas that changed
- a list of the changes

There are two kinds of photo: the survey photo uploaded with a scan, and the scanner's own photos taken from inside the E57 file.

Backend: FastAPI (`main.py` + `backend/`). Frontend: plain HTML and ES modules in `frontend/`, with no build step.

## Architecture & Patterns

**Request flow**
```
library.html ──POST /api/surveys──▶ uploads.py ──▶ data/scans/<id>.e57 + surveys.json (status=preparing)
                                         └─ BackgroundTask ─▶ prepare.py ─▶ data/cache/<id>/{cloud.ply, station.json, photo_N.jpg}
                                                                          └─ status=ready | failed(+error)
index.html ──GET cloud/station──▶ viewer3d.js (Three.js)
           ──GET /api/compare──▶ compare.py (OpenCV) ─▶ regions ─▶ pictures.js (SVG outlines)
```

**Backend**
- `main.py` contains every route. Helpers: `_find()` (404), `_prepared_file()` (409 if not prepared), `_picture_path()` (falls back to the demo photo for the role and stays inside `data/`). The `StaticFiles` mount at `/` **must stay last**.
- `backend/prepare.py` reads the E57 with `pye57`, then:
  - thins the points to one per 3 cm cube (`thin_out`), capped at 3M points
  - subtracts a shared centre for each location (`data/cache/offsets.json`). The first survey of a location sets it. This keeps every survey of a place aligned and keeps coordinates small enough for the browser's float32.
  - writes a binary PLY and extracts the photos embedded in the E57
  - can also run from the command line (`python -m backend.prepare`)
- `backend/compare.py` compares two photos in 2D: blur → `absdiff` (largest change across the colour channels) → threshold → morphology → contours. Each region is rated major or small. Results are cached in memory, keyed by path and file modification time. Polygons are in the After photo's original pixels.
- `backend/spike_e57.py` is a standalone tool that inspects an E57 without changing it. The app doesn't use it.

**Frontend: one-way state → render**
- Each page has one `state` object. Event handlers change `state`, then call `render()`, which makes the DOM match it.
- `calendar.js` holds no state. It receives data and reports clicks through `onPick` and `onMonth`.
- `viewer3d.js` and `pictures.js` are widgets created once (`createViewer`, `createPhotos`). They keep their own Three.js or DOM objects and redraw only when their key changes, so calling them on every `render()` is cheap. Exception: the photo slider calls `photos.setSplit()` directly, without a full `render()`, so dragging stays smooth.
- `viewer3d.js` keeps each survey's PLY and `station.json` in memory for reuse. It converts PLY colours from sRGB to linear. A `requestId` counter makes it ignore stale responses. Scans are **Z-up** (`camera.up = (0,0,1)`). Clicking a station marker (via raycasting) opens the photos card.
- Before/After: the earlier date is always **Before**, whatever order the user clicked them in (`setPicks`).
- The library page polls every 3 s while any survey is `preparing`. It links to the compare page as `/?before=<id>&after=<id>`.
- Three.js is vendored in `frontend/vendor/three` and loaded through the import map in `index.html`.

## Stack Best Practices

- Python 3.13 with `uv`. Add dependencies with `uv add` so `uv.lock` stays in sync. The Dockerfile uses `uv sync --frozen`.
- Put numbers and paths in `backend/config.py` (voxel size, upload limits, comparison thresholds, photo size).
- Change `data/surveys.json` only through `backend/surveys.py` (`add_survey` / `update_survey` / `remove_survey`). `update_survey` re-validates the model, so a bad status value is rejected.
- Write files the safe way: to a `.part` or `.tmp` file first, then `replace()` (see `uploads.py`, `write_ply`, `_save`). A half-written file must never appear under its final name.
- Use plain `def` routes for blocking work (pye57, OpenCV, file IO). Use `async def` only when the route awaits.
- On the frontend, build DOM elements with `document.createElement` and `textContent` (the `make()` helper), not `innerHTML` with user text. All fetches go through `frontend/api.js`.
- Dates: `Survey.date` is the date the scan was **collected**. The frontend parses ISO dates as ``new Date(`${iso}T00:00`)`` so they don't shift with the time zone. The DDMMYY date in a scan's file name (`date_from_name` / `dateFromName`) is parsed the same way in Python and JS. Keep the two in sync.

## Anti-Patterns

- **Running more than one uvicorn worker.** The `surveys.json` lock and `_prepare_lock` only work inside one process.
- Registering a route after the `app.mount("/", StaticFiles...)` line. It will never be reached.
- Reading or writing `surveys.json` directly, or building `data/` paths from user input without the `is_relative_to(DATA_DIR)` check.
- Preparing E57s during a request, or more than one at a time. Each needs 2–3 GB of RAM.
- Deleting files that aren't named after the survey id. Hand-copied scans (e.g. `data/office_2023.e57`) must survive a delete.
- Changing a location's entry in `offsets.json` after surveys have been prepared. Every cloud at that location would then be misaligned until re-prepared with `--force`.
- Treating 2D photo differences as true 3D change. Scanner photos come from slightly different positions, so some outlines are just parallax. The UI says so, and the docs should too.
- Hard-coding survey ids in tests. The ids are random 8-character hex strings.

## Data Models

`data/surveys.json` → `Registry { locations: list[str], surveys: list[Survey] }` (`backend/surveys.py`):

| Field | Type | Notes |
|---|---|---|
| `id` | str | `uuid4().hex[:8]`. Used to name the files in `scans/`, `pictures/` and `cache/` |
| `date` | date | Date the scan was collected (can't be in the future) |
| `location` | str | Must match exactly for surveys to be compared. A new name is added to `locations` |
| `label` | str | Optional |
| `scan` / `picture` | str / str\|None | Paths **relative to `data/`** |
| `file_name`, `bytes` | str, int | Original upload name and size, for display |
| `status` | `preparing \| ready \| failed` | `error` holds `"ExcType: message"` when it failed |
| `header_date` | date\|None | DDMMYY date found in the E57's scan name |
| `added_at` | datetime (UTC) | |

Files written by preparation, in `data/cache/<id>/`:
- `cloud.ply`: binary little-endian, float32 xyz + uint8 rgb, 15 bytes per point
- `station.json`: `position`, `offset`, `bounds_min/max`, `points_original/kept`, `photos[] {index, file, type, original_size}`, `up_axis: "z"`

`GET /api/compare` returns:
- `summary {regions, major, small, changed_percent, unchanged_percent, text}`
- `regions[] {id, x, y, w, h, area_percent, mean_diff, severity, polygon, description}`
- `image_size`
- `source`: `"scanner"` or `"survey"`

## Security & Configuration

- Uploads are checked by their first bytes, not the file extension: `ASTM-E57` for scans, JPEG or PNG for photos. They are streamed in 1 MB chunks with size limits (scan 2 GB, photo 25 MB). An upload is refused if less than 5 GB of disk is free. An upload succeeds or fails as a whole: if the photo fails, the scan is removed too.
- Picture paths read from `surveys.json` are resolved and must stay inside `data/`.
- Docker: the app runs as a non-root user (uid 1000) and listens only on `127.0.0.1:8000`. `./data` is a volume, so rebuilding the image keeps uploads. Memory is capped at 4 GB. A healthcheck calls `/api/health`.
- The app has **no authentication**. Anyone who can reach port 8000 can upload and delete. Keep it bound to localhost.
- `data/scans/`, `data/cache/` and `*.e57` are git-ignored. The scans are client data, so never commit them.

## Commands & Scripts

```bash
uv sync                                                   # install deps (+ dev: pytest)
uv run uvicorn main:app --reload                          # dev server → http://127.0.0.1:8000  (API docs: /docs, library: /library.html)
uv run pytest                                             # all tests
uv run pytest tests/test_api.py::test_get_one_survey      # one test
uv run python -m backend.prepare [--survey ID] [--force]  # (re)prepare E57s offline
uv run python -m backend.spike_e57 data/scans/X.e57 [--extract N] [--read-scan I]   # inspect an E57
docker compose up -d --build                              # run in a container
```

Tests: the `data_dir` fixture copies `surveys.json` to `tmp_path` and redirects `DATA_DIR` and `SURVEYS_FILE`. It does **not** redirect `CACHE_DIR`, `PICTURES_DIR` or `SCANS_DIR`. Known issue: `tests/test_api.py` still uses the old sample ids (`"2023"`, `pictures/before.jpg`), so 3 tests fail against the current `data/surveys.json`.

Project skills are in `.claude/skills/`. `fastapi-router-py` is customised for adding endpoints to this codebase.
