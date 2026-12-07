from __future__ import annotations

import datetime as dt
import json
import os
import threading
from typing import Literal

from pydantic import BaseModel, Field

from backend import config

Status = Literal["preparing", "ready", "failed"]


class Survey(BaseModel):
    """One scan of one location on one date."""

    id: str
    date: dt.date                      # date the scan was COLLECTED (not uploaded)
    location: str
    label: str = ""
    scan: str                          # path relative to data/, e.g. "scans/office_2023.e57"
    file_name: str                     # original name, for display only
    bytes: int = Field(ge=0)
    picture: str | None = None         # path relative to data/, or None
    status: Status = "preparing"
    error: str | None = None
    header_date: dt.date | None = None
    added_at: dt.datetime


class Registry(BaseModel):
    """The whole surveys.json file."""

    locations: list[str]
    surveys: list[Survey]


class SurveyNotFound(KeyError):
    """Raised when no survey has the requested id."""


# One lock for the whole file: two requests must never write at the same time.
_lock = threading.Lock()


def load() -> Registry:
    """Read and validate surveys.json. Raises a clear error if the file is wrong."""
    with config.SURVEYS_FILE.open(encoding="utf-8") as f:
        return Registry.model_validate(json.load(f))


def _save(registry: Registry) -> None:
    """Write the registry atomically: write a temp file, then swap it in.

    If the app crashes half-way, the old surveys.json is still complete,
    because os.replace() swaps the files in a single step.
    """
    path = config.SURVEYS_FILE
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(registry.model_dump(mode="json"), f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def list_surveys(location: str | None = None) -> list[Survey]:
    """All surveys, oldest first, optionally only for one location."""
    surveys = load().surveys
    if location is not None:
        surveys = [s for s in surveys if s.location == location]
    return sorted(surveys, key=lambda s: s.date)


def list_locations() -> list[str]:
    """Location names for the upload form's drop-down."""
    return load().locations


def get_survey(survey_id: str) -> Survey:
    """One survey by id, or SurveyNotFound."""
    for survey in load().surveys:
        if survey.id == survey_id:
            return survey
    raise SurveyNotFound(survey_id)

def add_location(name: str) -> None:
    """Add a location name to the list (used when an upload names a new place)."""
    with _lock:
        registry = load()
        if name not in registry.locations:
            registry.locations.append(name)
            _save(registry)

def add_survey(survey: Survey) -> Survey:
    """Add a new survey. Refuses a duplicate id."""
    with _lock:
        registry = load()
        if any(s.id == survey.id for s in registry.surveys):
            raise ValueError(f"Survey id already exists: {survey.id}")
        registry.surveys.append(survey)
        _save(registry)
    return survey


def update_survey(survey_id: str, **changes) -> Survey:
    """Change some fields of a survey, e.g. update_survey("2023", status="ready")."""
    with _lock:
        registry = load()
        for i, survey in enumerate(registry.surveys):
            if survey.id == survey_id:
                # Re-validate, so a typo like status="redy" is rejected.
                updated = Survey.model_validate(survey.model_dump() | changes)
                registry.surveys[i] = updated
                _save(registry)
                return updated
    raise SurveyNotFound(survey_id)


def remove_survey(survey_id: str) -> Survey:
    """Delete a survey from the registry and return it (files are removed elsewhere)."""
    with _lock:
        registry = load()
        for i, survey in enumerate(registry.surveys):
            if survey.id == survey_id:
                removed = registry.surveys.pop(i)
                _save(registry)
                return removed
    raise SurveyNotFound(survey_id)

