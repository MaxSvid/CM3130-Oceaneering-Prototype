"""Story Vision: FastAPI entry point.

Run from the repo root:  uv run uvicorn main:app --reload
Then open:               http://127.0.0.1:8000   (API docs: /docs)
"""
import json
import threading
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend import config, surveys
from backend.compare import compare_pictures
from backend.prepare import prepare_survey
from backend.surveys import Survey, SurveyNotFound
from backend.uploads import UploadError, delete_survey_files, save_survey

app = FastAPI(title="Story Vision", version="0.5.0")


def _find(survey_id: str) -> Survey:
    """Get a survey or answer 404 (used by every route that takes a survey id)."""
    try:
        return surveys.get_survey(survey_id)
    except SurveyNotFound:
        raise HTTPException(status_code=404, detail=f"Survey not found: {survey_id}")


def _station_photo(survey: Survey, view: int) -> Path | None:
    """One of the scanner's own photos, saved in data/cache/<id>/ when the E57 was prepared."""
    if not 0 <= view < 20:
        return None
    path = config.CACHE_DIR / survey.id / f"photo_{view}.jpg"
    return path if path.is_file() else None


def _picture_path(survey: Survey, role: str | None = None) -> Path | None:
    """Full path of the survey's photo, or None if it has none / the file is missing.

    If the survey has no photo of its own and we know its role ("before" or "after"),
    the demo photo for that role is used instead, so any two scans can be compared.
    Safety: never return a file outside data/, even if surveys.json is edited badly.
    """
    if survey.picture:
        path = (config.DATA_DIR / survey.picture).resolve()
        if path.is_relative_to(config.DATA_DIR.resolve()) and path.is_file():
            return path
    # getattr with a default: works even if config.py doesn't have these lines yet
    pictures = getattr(config, "PICTURES_DIR", config.DATA_DIR / "pictures")
    demo = {
        "before": getattr(config, "DEMO_PICTURE_BEFORE", pictures / "survey_2023.png"),
        "after": getattr(config, "DEMO_PICTURE_AFTER", pictures / "survey_2026.png"),
    }.get(role)
    if demo is not None and demo.is_file():
        return demo
    return None


@app.get("/api/health")
def health() -> dict:
    """Simple check that the server is running."""
    return {"status": "ok"}


@app.get("/api/surveys")
def list_surveys(location: str | None = None) -> dict:
    """All surveys (oldest first) and the list of locations.

    Optional filter: /api/surveys?location=Office · Level 1
    """
    return {
        "locations": surveys.list_locations(),
        "surveys": surveys.list_surveys(location),
    }


@app.get("/api/surveys/{survey_id}")
def get_survey(survey_id: str) -> Survey:
    """One survey by id (404 if unknown)."""
    return _find(survey_id)


# Only ONE E57 preparation at a time: each one needs 2-3 GB of memory for a
# 26-million-point scan, so two at once could run a small server out of memory.
# A second upload simply waits (its status stays "preparing") until the first is done.
_prepare_lock = threading.Lock()


def _prepare_in_background(survey_id: str) -> None:
    """Run the E57 preparation after the upload answer has been sent.
    prepare_survey() records 'ready' or 'failed' itself, so errors are not raised again here."""
    with _prepare_lock:
        try:
            prepare_survey(survey_id)
        except Exception:
            pass


@app.post("/api/surveys", status_code=202)
async def upload_survey(
    background: BackgroundTasks,
    scan: UploadFile = File(..., description="The E57 scan"),
    date: str = Form(..., description="Date the scan was collected, YYYY-MM-DD"),
    location: str = Form(...),
    label: str = Form(""),
    picture: UploadFile | None = File(None, description="Optional survey photo (JPEG or PNG)"),
) -> Survey:
    """Add a survey: save the files, answer straight away (status 'preparing'),
    then prepare the E57 in the background. 202 = 'accepted, still working on it'."""
    try:
        survey = await save_survey(scan, date, location, label, picture)
    except UploadError as err:
        raise HTTPException(status_code=400, detail=str(err))
    background.add_task(_prepare_in_background, survey.id)
    return survey


@app.delete("/api/surveys/{survey_id}")
def delete_survey(survey_id: str) -> dict:
    """Remove a survey from the library, with the files that were uploaded for it."""
    survey = _find(survey_id)
    if survey.status == "preparing":
        raise HTTPException(status_code=409, detail="Wait until the survey has finished preparing")
    surveys.remove_survey(survey_id)
    delete_survey_files(survey)
    return {"deleted": survey_id}


@app.get("/api/surveys/{survey_id}/picture")
def get_picture(survey_id: str, role: str | None = None, view: int | None = None) -> FileResponse:
    """The photo for a survey. ?view=N = the scanner's photo N from the E57;
    otherwise the survey photo (?role=before|after falls back to the demo photo)."""
    survey = _find(survey_id)
    path = _station_photo(survey, view) if view is not None else _picture_path(survey, role)
    if path is None:
        raise HTTPException(status_code=404, detail="No photo for this survey")
    return FileResponse(path)


def _prepared_file(survey_id: str, name: str) -> Path:
    """A file made by backend/prepare.py for this survey, or a clear error."""
    survey = _find(survey_id)
    path = config.CACHE_DIR / survey.id / name
    if not path.is_file():
        raise HTTPException(status_code=409, detail="This survey is not prepared yet: run  uv run python -m backend.prepare")
    return path


@app.get("/api/surveys/{survey_id}/station")
def get_station(survey_id: str) -> dict:
    """Scanner position, photo list and cloud size for one survey (from station.json)."""
    return json.loads(_prepared_file(survey_id, "station.json").read_text(encoding="utf-8"))


@app.get("/api/surveys/{survey_id}/cloud")
def get_cloud(survey_id: str) -> FileResponse:
    """The thinned-out point cloud as a binary PLY file (loaded by Three.js in Step 5)."""
    return FileResponse(_prepared_file(survey_id, "cloud.ply"), media_type="application/octet-stream")


@app.get("/api/surveys/{survey_id}/photos/{index}")
def get_station_photo(survey_id: str, index: int) -> FileResponse:
    """One of the station's photos taken out of the E57 (index 0, 1, 2 ...)."""
    return FileResponse(_prepared_file(survey_id, f"photo_{index}.jpg"), media_type="image/jpeg")


@app.get("/api/compare")
def compare(before: str, after: str, view: int | None = None) -> dict:
    """Changed regions between the Before and After photos (plan §5.3).
    ?view=N compares the scanner's own photo N of both surveys (taken from the E57)."""
    if before == after:
        raise HTTPException(status_code=400, detail="Pick two different surveys")
    before_survey, after_survey = _find(before), _find(after)
    if view is not None:
        before_path, after_path = _station_photo(before_survey, view), _station_photo(after_survey, view)
        if before_path is None or after_path is None:
            raise HTTPException(status_code=409, detail=f"Scanner view {view + 1} is missing for one of the surveys")
    else:
        before_path, after_path = _picture_path(before_survey, "before"), _picture_path(after_survey, "after")
        if before_path is None or after_path is None:
            raise HTTPException(status_code=409, detail="Both surveys need a photo to compare")
    try:
        result = compare_pictures(before_path, after_path)
    except ValueError as err:                       # e.g. a broken image file
        raise HTTPException(status_code=422, detail=str(err))
    return {"before": before, "after": after, "view": view,
            "source": "scanner" if view is not None else "survey", **result}


# Serve the frontend. This MUST stay last: "/" matches every path,
# so a route added after it would never be reached.
app.mount("/", StaticFiles(directory=config.FRONTEND_DIR, html=True), name="frontend")