from __future__ import annotations

import datetime as dt
import shutil
import uuid
from pathlib import Path

from fastapi import UploadFile

from backend import config, surveys
from backend.surveys import Survey

E57_SIGNATURE = b"ASTM-E57"
PICTURE_TYPES = {b"\xff\xd8\xff": "jpg", b"\x89PNG\r\n\x1a\n": "png"}   # first bytes -> extension


class UploadError(ValueError):
    """A problem the user can fix (wrong file, too big, missing field...)."""


async def _stream_to(upload: UploadFile, target: Path, max_bytes: int) -> tuple[int, bytes]:
    """Copy an upload to `target` piece by piece. Returns (size, first 16 bytes)."""
    part = target.with_name(target.name + ".part")
    size, head = 0, b""
    try:
        with part.open("wb") as out:
            while chunk := await upload.read(config.UPLOAD_CHUNK):
                if not head:
                    head = chunk[:16]
                size += len(chunk)
                if size > max_bytes:
                    raise UploadError(f"File is too big (limit {max_bytes // 1024**2:,} MB)")
                out.write(chunk)
        return size, head
    except BaseException:
        part.unlink(missing_ok=True)          # never leave half a file behind
        raise


def _check_free_space() -> None:
    free = shutil.disk_usage(config.DATA_DIR).free
    if free < config.MIN_FREE_DISK:
        raise UploadError(f"Not enough free disk space ({free / 1024**3:.1f} GB left)")


async def save_survey(scan: UploadFile, date: str, location: str, label: str = "",
                      picture: UploadFile | None = None) -> Survey:
    """Check the form, save the files and add the survey as 'preparing'."""
    # 1. Form fields
    try:
        collected = dt.date.fromisoformat(date)
    except ValueError:
        raise UploadError("Date collected must be a real date (YYYY-MM-DD)")
    if collected > dt.date.today():
        raise UploadError("Date collected cannot be in the future")
    location = location.strip()
    if not location:
        raise UploadError("Choose a location")
    if not (scan.filename or "").lower().endswith(".e57"):
        raise UploadError("The scan must be an .e57 file")
    _check_free_space()

    survey_id = uuid.uuid4().hex[:8]          # our own short id, e.g. "3f9a1c2e"
    config.SCANS_DIR.mkdir(parents=True, exist_ok=True)
    scan_path = config.SCANS_DIR / f"{survey_id}.e57"

    # 2. The E57 file: stream, then check its signature
    size, head = await _stream_to(scan, scan_path, config.MAX_UPLOAD_BYTES)
    part = scan_path.with_name(scan_path.name + ".part")
    if not head.startswith(E57_SIGNATURE):
        part.unlink(missing_ok=True)
        raise UploadError("This is not an E57 scan (the file does not start with 'ASTM-E57')")
    part.replace(scan_path)

    # 3. Optional survey photo (e.g. a site photo for the Before/After comparison)
    picture_rel = None
    try:
        if picture is not None and picture.filename:
            config.PICTURES_DIR.mkdir(parents=True, exist_ok=True)
            tmp = config.PICTURES_DIR / f"{survey_id}.upload"
            _, phead = await _stream_to(picture, tmp, config.MAX_PICTURE_BYTES)
            ext = next((e for magic, e in PICTURE_TYPES.items() if phead.startswith(magic)), None)
            ppart = tmp.with_name(tmp.name + ".part")
            if ext is None:
                ppart.unlink(missing_ok=True)
                raise UploadError("The photo must be a JPEG or PNG image")
            ppart.replace(config.PICTURES_DIR / f"{survey_id}.{ext}")
            picture_rel = f"pictures/{survey_id}.{ext}"
    except BaseException:
        scan_path.unlink(missing_ok=True)     # all or nothing: no scan without its form
        raise

    # 4. Registry: a new location is added to the list automatically
    registry = surveys.load()
    if location not in registry.locations:
        surveys.add_location(location)
    survey = Survey(
        id=survey_id, date=collected, location=location, label=label.strip(),
        scan=f"scans/{survey_id}.e57", file_name=Path(scan.filename).name, bytes=size,
        picture=picture_rel, status="preparing",
        added_at=dt.datetime.now(dt.timezone.utc).replace(microsecond=0),
    )
    return surveys.add_survey(survey)


def delete_survey_files(survey: Survey) -> None:
    """Remove the files that belong ONLY to this survey.

    Files we created for an upload are named after the survey id, so only those are
    deleted. Hand-copied files (like the client's office scans) are left alone.
    """
    for rel in (survey.scan, survey.picture):
        if rel and Path(rel).stem == survey.id:
            (config.DATA_DIR / rel).unlink(missing_ok=True)
    shutil.rmtree(config.CACHE_DIR / survey.id, ignore_errors=True)