from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import pye57
from plyfile import PlyData, PlyElement

from backend import config, surveys

_prepare_lock = threading.Lock()        # one E57 at a time: each one needs a lot of memory
_offsets_lock = threading.Lock()
PHOTO_TYPES = ("pinholeRepresentation", "sphericalRepresentation", "cylindricalRepresentation")


# helpers
def date_from_name(name: str) -> dt.date | None:
    """Find a DDMMYY date in a scan name, e.g. 'BALMORAL-HUB-GDi-121023-Setup-017' -> 2023-10-12.

    The (?<!\\d) and (?!\\d) parts make sure we only take a group of exactly 6 digits,
    so a longer number like the scanner serial '2986296' is ignored.
    """
    for match in re.finditer(r"(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)", name):
        day, month, year = (int(g) for g in match.groups())
        try:
            return dt.date(2000 + year, month, day)
        except ValueError:          # e.g. '991399' is not a real date, keep looking
            continue
    return None


def location_offset(location: str, station_xyz: np.ndarray) -> np.ndarray:
    """The shared centre for a location (metres in site coordinates).

    Site coordinates are big numbers (x ≈ 112, y ≈ 200). The browser stores points as
    32-bit floats, which lose millimetres on big numbers, so we subtract a centre first.
    All surveys of the SAME location use the SAME centre, so they still line up.
    """
    with _offsets_lock:
        offsets = json.loads(config.OFFSETS_FILE.read_text()) if config.OFFSETS_FILE.exists() else {}
        if location not in offsets:
            offsets[location] = [round(float(v), 1) for v in station_xyz]   # the first survey decides
            config.OFFSETS_FILE.parent.mkdir(parents=True, exist_ok=True)
            config.OFFSETS_FILE.write_text(json.dumps(offsets, indent=2, ensure_ascii=False))
        return np.array(offsets[location], dtype=np.float64)


def thin_out(xyz: np.ndarray, voxel: float, max_points: int, seed: int = 0) -> np.ndarray:
    """Return the indexes of the points to keep.

    1. Voxel grid: split space into cubes of `voxel` metres and keep ONE point per cube.
       This removes the dense areas near the scanner but keeps far walls, so the cloud
       stays even. (Random thinning would keep too much near the scanner.)
    2. If it is still too big, take a random sample down to `max_points`.
    """
    cells = np.floor((xyz - xyz.min(axis=0)) / voxel).astype(np.int64)
    dims = cells.max(axis=0) + 1
    keys = (cells[:, 0] * dims[1] + cells[:, 1]) * dims[2] + cells[:, 2]   # one number per cube
    _, keep = np.unique(keys, return_index=True)
    if len(keep) > max_points:
        keep = np.random.default_rng(seed).choice(keep, max_points, replace=False)
    return np.sort(keep)


def write_ply(path: Path, xyz: np.ndarray, rgb: np.ndarray) -> None:
    """Binary PLY with float32 x, y, z and uint8 red, green, blue (15 bytes per point)."""
    vertex = np.empty(len(xyz), dtype=[("x", "f4"), ("y", "f4"), ("z", "f4"),
                                       ("red", "u1"), ("green", "u1"), ("blue", "u1")])
    vertex["x"], vertex["y"], vertex["z"] = xyz[:, 0], xyz[:, 1], xyz[:, 2]
    vertex["red"], vertex["green"], vertex["blue"] = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    tmp = path.with_name(path.name + ".tmp")
    PlyData([PlyElement.describe(vertex, "vertex")], byte_order="<").write(str(tmp))
    tmp.replace(path)                           # only a complete file ever appears as cloud.ply


def read_colours(scan: dict, count: int) -> np.ndarray:
    """RGB colours if the scan has them, otherwise grey from intensity, otherwise plain grey."""
    if "colorRed" in scan:
        return np.c_[scan["colorRed"], scan["colorGreen"], scan["colorBlue"]].astype(np.uint8)
    if "intensity" in scan:
        i = scan["intensity"].astype(np.float32)
        grey = (255 * (i - i.min()) / max(float(i.max() - i.min()), 1e-6)).astype(np.uint8)
        return np.repeat(grey[:, None], 3, axis=1)
    return np.full((count, 3), 170, np.uint8)


def extract_photos(e57: pye57.E57, out_dir: Path) -> list[dict]:
    """Save every photo in the E57 as a web-sized JPEG; return a list describing them."""
    root = e57.image_file.root()
    if not root.isDefined("images2D"):
        return []
    photos = []
    for i, image in enumerate(root["images2D"]):
        kind = next((k for k in PHOTO_TYPES if image.isDefined(k)), None)
        if kind is None:
            continue
        rep = image[kind]
        field = "jpegImage" if rep.isDefined("jpegImage") else "pngImage" if rep.isDefined("pngImage") else None
        if field is None:
            continue
        blob = rep[field]
        raw = np.zeros(blob.byteCount(), dtype=np.uint8)
        blob.read(raw, 0, blob.byteCount())                     # copy the bytes out of the E57
        picture = cv2.imdecode(raw, cv2.IMREAD_COLOR)
        if picture is None:
            continue
        h, w = picture.shape[:2]
        scale = min(1.0, config.PHOTO_WEB_SIZE / max(h, w))
        if scale < 1.0:
            picture = cv2.resize(picture, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
        name = f"photo_{len(photos)}.jpg"
        cv2.imwrite(str(out_dir / name), picture, [cv2.IMWRITE_JPEG_QUALITY, config.PHOTO_JPEG_QUALITY])
        photos.append({"index": len(photos), "file": name, "type": kind.replace("Representation", ""),
                       "original_size": [w, h]})
    return photos


#  the main job
def prepare_survey(survey_id: str) -> None:
    """Prepare one survey. Sets its status to 'preparing', then 'ready' or 'failed' (with the error)."""
    survey = surveys.get_survey(survey_id)
    scan_path = config.DATA_DIR / survey.scan
    out_dir = config.CACHE_DIR / survey_id
    surveys.update_survey(survey_id, status="preparing", error=None)
    started = time.perf_counter()
    try:
        with _prepare_lock:
            out_dir.mkdir(parents=True, exist_ok=True)
            e57 = pye57.E57(str(scan_path))                      # read-only
            try:
                header = e57.get_header(0)
                node = e57.data3d[0]
                scan_name = node["name"].value() if node.isDefined("name") else scan_path.stem
                station_xyz = np.array(header.translation, dtype=np.float64)

                # 1. points in site coordinates (transform=True applies the station's pose).
                #    Read intensity only when there are no colours: it saves memory on big scans.
                has_colour = "colorRed" in header.point_fields
                scan = e57.read_scan(0, colors=has_colour, intensity=not has_colour, ignore_missing_fields=True)
                xyz = np.c_[scan["cartesianX"], scan["cartesianY"], scan["cartesianZ"]]
                rgb = read_colours(scan, len(xyz))
                total = len(xyz)
                del scan                                         # free memory early

                # 2. thin out, 3. move to the location's shared centre
                keep = thin_out(xyz, config.VOXEL_SIZE, config.MAX_POINTS)
                offset = location_offset(survey.location, station_xyz)
                xyz = (xyz[keep] - offset).astype(np.float32)
                rgb = rgb[keep]
                write_ply(out_dir / "cloud.ply", xyz, rgb)

                # 4. photos
                photos = extract_photos(e57, out_dir)
            finally:
                e57.close()

            found_date = date_from_name(scan_name)
            station = {
                "survey_id": survey_id,
                "scan_name": scan_name,
                "date_in_name": found_date.isoformat() if found_date else None,
                "position": [round(float(v), 3) for v in station_xyz - offset],   # same frame as cloud.ply
                "offset": offset.tolist(),
                "points_original": int(total),
                "points_kept": int(len(xyz)),
                "bounds_min": [round(float(v), 3) for v in xyz.min(axis=0)],
                "bounds_max": [round(float(v), 3) for v in xyz.max(axis=0)],
                "photos": photos,
                "up_axis": "z",
                "prepared_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            }
            (out_dir / "station.json").write_text(json.dumps(station, indent=2, ensure_ascii=False))

        surveys.update_survey(survey_id, status="ready", error=None, header_date=found_date)
        print(f"[{survey_id}] ready: {total:,} → {len(xyz):,} points, {len(photos)} photos, "
              f"{(out_dir / 'cloud.ply').stat().st_size / 1024**2:.0f} MB, {time.perf_counter() - started:.0f} s")
    except Exception as err:                                     # record the problem, don't crash the app
        surveys.update_survey(survey_id, status="failed", error=f"{type(err).__name__}: {err}")
        print(f"[{survey_id}] FAILED: {type(err).__name__}: {err}")
        raise


def is_prepared(survey_id: str) -> bool:
    out = config.CACHE_DIR / survey_id
    return (out / "cloud.ply").exists() and (out / "station.json").exists()


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare E57 surveys for the browser.")
    parser.add_argument("--survey", help="only this survey id")
    parser.add_argument("--force", action="store_true", help="prepare again even if already done")
    args = parser.parse_args()

    todo = [s for s in surveys.list_surveys() if args.survey in (None, s.id)]
    if not todo:
        raise SystemExit(f"No survey with id {args.survey!r}")
    for survey in todo:
        if is_prepared(survey.id) and not args.force:
            print(f"[{survey.id}] already prepared (use --force to redo)")
            continue
        if not (config.DATA_DIR / survey.scan).is_file():
            print(f"[{survey.id}] skipped: E57 file not found at data/{survey.scan}")
            continue
        try:
            prepare_survey(survey.id)
        except Exception:
            pass                                                 # already reported; carry on with the next


if __name__ == "__main__":
    main()