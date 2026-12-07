# Story Vision – Oceaneering Vision prototype

**CM3130 Interdisciplinary Team Project · Robert Gordon University · Team No Name**
**Client:** Glenn, Business Analyst, Oceaneering (product: Vision)

Story Vision is a proof of concept for Vision. You pick two survey dates on a calendar and see what changed at the same place between the two laser scans.

> *"You see differences in the image, that's the main point of the proof of concept."* (Glenn, client meeting 2, 13 Nov 2026)

---

## What it does

| Feature | What you can do |
|---|---|
| **Survey library** (`/library.html`) | Upload an E57 scan with its date and location. The date is suggested from the file name. Files that are not E57 are refused. A survey shows *Preparing…* → *Ready*. Tick two surveys → **Compare selected**. |
| **Calendar** (`/`) | Only days that have a survey can be picked. The earlier date is always **Before**, the later one **After**. |
| **3D view** | Both scans in 3D (Three.js) with **Before / After / Changes**. You can rotate the view and see the scan station markers. The view keeps its angle when the date changes. |
| **Show changes** | Compares the Before and After photos taken by the scanner. Each change is outlined and rated **major (red)** or **small (amber)**, then described in words (e.g. *"Major change in the centre of the photo (4.2% of the view)"*). A summary and a Before/After slider are included. |
| **Photo selector** | Choose any of the scanner's 6 photos (*Scanner view 1–6*) or the survey photo. |
| **Fits every screen** | Works on laptop, tablet and phone. Vision-style colours; all text passes WCAG AA contrast. |
| **Runs offline** | Packaged with Docker. One command to start, and no internet needed. |

---

## Quick start

### Option A: Docker (recommended)

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/).

```bash
docker compose up -d --build
```

Open **http://localhost:8000**. To stop it:

```bash
docker compose down
```

Uploaded surveys are kept in the `data/` folder on your computer, so they are still there after a restart or rebuild.

> On Linux, give the container access to the data folder once: `sudo chown -R 1000:1000 data`

### Option B: Python with uv (for development)

You need Python 3.13 and [uv](https://docs.astral.sh/uv/).

```bash
uv sync
uv run fastapi dev main.py
```

Open **http://127.0.0.1:8000**. The server restarts by itself when you save a Python file.

### Run the tests

```bash
uv run pytest
```

---

## How to use it

1. Open **Survey library** and drag an `.e57` scan onto the upload box.
2. Check the **date collected** and **location**, then click **Upload**. Two surveys can only be compared if they have *exactly the same location*.
3. Wait until the survey shows **Ready**. A 25-million-point scan takes about 13 seconds.
4. Tick two surveys of the same location and click **Compare selected**.
5. On the Compare page, switch between **Before / After / Changes** in 3D.
6. Turn on **Show changes** to open the photos with the change outlines and the summary.
7. Use the **Photo** dropdown to check the other scanner views.

---

## How it works

```
E57 upload ──► data/scans/<id>.e57           (original, never modified)
     │
     ▼  background task, one at a time (backend/prepare.py)
data/cache/<id>/
     ├── cloud.ply        thinned point cloud for the browser (~25 M → <0.7 M points)
     ├── station.json     scanner position, photo list, cloud size
     └── photo_0..5.jpg   the scanner's 6 photos (cube faces)
     │
     ▼  /api/compare?before=<id>&after=<id>&view=<n>   (backend/compare.py)
OpenCV: resize → blur → colour difference → threshold → clean-up → regions
     → each region: position, size (% of photo), major / small, sentence
```

- **Major change:** the region covers at least 1% of the photo, or the colour difference is strong.
- Results are cached in memory, so the same pair is only computed once.
- E57 files are only read during preparation, never inside a normal page request.

---

## Project structure

```
├── main.py                 FastAPI app: API routes + serves the frontend
├── backend/
│   ├── config.py           paths and settings (folders, limits, comparison thresholds)
│   ├── surveys.py          survey records (data/surveys.json, atomic writes)
│   ├── uploads.py          streamed upload, E57 signature check, safe file names
│   ├── prepare.py          E57 → thinned cloud + station photos
│   └── compare.py          photo comparison with OpenCV + text descriptions
├── frontend/
│   ├── index.html, app.js  Compare page (state → render)
│   ├── library.html, library.js   Survey library page
│   ├── calendar.js, pictures.js, viewer3d.js, api.js
│   ├── styles.css          design tokens + layout
│   └── vendor/three/       Three.js (bundled, so it works offline)
├── tests/                  pytest tests
├── docs/                   build plan, AWS production design, decision records, Git guide
├── CLAUDE.md               project rules for Claude Code
├── .claude/skills/         Claude skills used to build and extend the project
├── Dockerfile, compose.yaml
└── pyproject.toml, uv.lock
```

### API

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Server check |
| GET | `/api/surveys` | All surveys and locations (`?location=` to filter) |
| POST | `/api/surveys` | Upload a survey (E57 + date + location), answers 202 |
| DELETE | `/api/surveys/{id}` | Remove a survey (not while preparing) |
| GET | `/api/surveys/{id}/station` | Scanner position and photo list |
| GET | `/api/surveys/{id}/cloud` | Thinned point cloud (PLY) |
| GET | `/api/surveys/{id}/picture?view=0..5` | Scanner photo, or survey photo without `view` |
| GET | `/api/compare?before=&after=&view=` | Changed regions + summary text |

Interactive API docs: **http://127.0.0.1:8000/docs**

---

## Data and confidentiality

- **The client's scans are not in this repository.** E57 files and the `data/` folder are excluded by `.gitignore`. The office scans belong to Oceaneering and are shared only through OneDrive.
- The prototype never modifies an uploaded E57 file and never uses a user's file name as a path on disk.
- This repository is **private**. Access is given to the client and the module team only.

---

## Continuing the project with Claude Code

We built the prototype with [Claude Code](https://claude.com/claude-code) (Anthropic) and left our set-up in the repository, so the next developer can carry on where we stopped.

| File | What it gives the next developer |
|---|---|
| `CLAUDE.md` | Rules Claude Code reads automatically: how to run and test, design style, safety rules (never modify E57 files, never commit scans or secrets) |
| `.claude/skills/` | The Claude skills we used to build and extend the prototype |
| `docs/IMPLEMENTATION_PLAN.md` | The build plan in phases |
| `docs/PRODUCTION_DESIGN.md`, `docs/adr/` | The AWS design (S3 for files, PostgreSQL for survey records) and why |

To continue a backlog item, open the repository in Claude Code and name the item, e.g. *"PB4: flag a change and add a note"*. All AI-written code must still be read and tested by a person.

---

## Further work (from the product backlog)

| ID | Item | Priority | What it needs |
|---|---|---|---|
| PB23 | Store all E57 surveys in one cloud location (AWS) | Should | Build from `docs/PRODUCTION_DESIGN.md` |
| PB18 | Hosted link for the client | Must (partly done) | Client's OK to host the office scans |
| PB24 | Changes measured point by point in 3D | Could | Scan alignment (e.g. ICP), then cloud-to-cloud distance |
| – | Added / removed / changed colours (green / red / yellow) | Could | Needs PB24 |
| PB4, PB6 | Flags with notes, timeline feed of flagged changes | Could | A database (PB23); shown in the Figma designs |
| PB5 | 2D plot plan coloured by change | Could | Client's plan files |
| PB9 | "X-ray" view for corrosion | Could | Real rig scans |
| PB8 | Warning when two scans don't line up | Won't (this time) | Same alignment work as PB24 |

**Known limitation:** in the office scans the scanner stood in slightly different spots in 2023 and 2026, so some outlines come from the camera moving, not from the room changing. On a rig, scans taken from marked tripod positions would reduce this.

---

## Tech stack

Python 3.13 · FastAPI · pye57 · NumPy · OpenCV · Three.js · plain HTML/CSS/JavaScript (ES modules, no build step) · Docker · uv · pytest

## Team

| Name | Role |
|---|---|
| Max Sviderskyi | Scrum Master, backend, product backlog |
| Dmytro | Frontend, UX, sprint planning |
| Matthew | User stories, testing and QA, acceptance criteria |
| Chris | Low-fi prototype, wireframes, documentation |
| Alex | E57 research, acceptance criteria |

Built for Oceaneering as part of CM3130 at Robert Gordon University, 2026. Under the module's Initial Terms, the project belongs to the client, and team members keep a copy of their own work for their portfolios.
