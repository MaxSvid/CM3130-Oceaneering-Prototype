---
name: fastapi-router-py
description: "Add or change a Story Vision API endpoint (main.py) end to end: route, Survey lookup/404 handling, config values, frontend/api.js helper, and a pytest test. Use when adding /api/... routes or new survey/compare features."
source: community (customised for Story Vision)
---

# Story Vision: adding an API endpoint

This project has **no routers package**. Every route lives in `main.py`, served by a single
uvicorn worker. Follow the patterns already in that file.

## 1. Route in `main.py`

- Add it **above** the final `app.mount("/", StaticFiles(...))` line. Anything registered after
  the mount is never reached.
- Prefix paths with `/api/`. Use plain `def` for sync work (file IO, OpenCV, pye57);
  only use `async def` when awaiting (e.g. `UploadFile.read`).
- Look up surveys with `_find(survey_id)`, which raises a 404 for you. Don't call `surveys.get_survey` directly in a route.
- For files made by `backend/prepare.py` (`cloud.ply`, `station.json`, `photo_N.jpg`), use
  `_prepared_file(survey_id, name)`. It returns 409 if the survey isn't prepared yet.
- Status codes used in this codebase:
  - `400` bad input the user can fix (`UploadError`, same survey picked twice)
  - `404` unknown survey / missing photo
  - `409` exists but not usable yet (still preparing, not prepared, missing scanner view)
  - `422` file exists but can't be processed (`ValueError` from `compare_pictures`)
  - `202` accepted with background work still running (upload)
- Return a Pydantic model (`Survey`) or a plain `dict`. Never return raw paths to the client.

```python
@app.get("/api/surveys/{survey_id}/thing")
def get_thing(survey_id: str) -> dict:
    """One-line docstring: it shows up at /docs."""
    survey = _find(survey_id)
    path = _prepared_file(survey.id, "thing.json")
    return json.loads(path.read_text(encoding="utf-8"))
```

## 2. Data and settings

- Put numbers and paths in `backend/config.py`, never in the route.
- Change `data/surveys.json` only through `backend/surveys.py` (`add_survey`, `update_survey`,
  `remove_survey`). They hold the lock and write atomically.
- If you add a field to `Survey`, give it a default so the existing `surveys.json` still validates.
- Any path built from user or registry data must be checked with
  `path.resolve().is_relative_to(config.DATA_DIR.resolve())`, as `_picture_path` does.
- Heavy work (reading an E57 uses 2–3 GB) goes in a `BackgroundTasks` job behind `_prepare_lock`, not in the request.

## 3. Frontend helper in `frontend/api.js`

Every backend call goes through `api.js`. Use `getJSON` for GETs and `sendJSON` for other methods.
Both throw `Error(detail)`, so pages can show the server's message.
Wrap ids in `encodeURIComponent` and build queries with `URLSearchParams`.

```js
export function fetchThing(surveyId) {
  return getJSON(`/api/surveys/${encodeURIComponent(surveyId)}/thing`);
}
```

In the page (`app.js` / `library.js`), store the result in `state` and call `render()`.
Don't write to the DOM from the fetch callback.

## 4. Test in `tests/test_api.py`

Use the `client` / `data_dir` fixtures. They give each test its own copy of `surveys.json`.
`CACHE_DIR`, `PICTURES_DIR` and `SCANS_DIR` are not redirected by the fixture, so monkeypatch
them if the route reads prepared files:

```python
def test_thing_not_prepared_is_409(client, data_dir, monkeypatch):
    from backend import config
    monkeypatch.setattr(config, "CACHE_DIR", data_dir / "cache")
    survey_id = client.get("/api/surveys").json()["surveys"][0]["id"]
    assert client.get(f"/api/surveys/{survey_id}/thing").status_code == 409
```

Run it with `uv run pytest tests/test_api.py -k thing`.

## Checklist

- [ ] Route sits above the static mount and has a docstring
- [ ] `_find` / `_prepared_file` used and status codes match the table above
- [ ] New tunables are in `config.py`
- [ ] `api.js` helper added and the page uses it through `state` + `render()`
- [ ] Test added and `uv run pytest` passes
