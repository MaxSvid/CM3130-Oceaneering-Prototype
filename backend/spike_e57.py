from __future__ import annotations

import argparse
import datetime as dt
import time
from pathlib import Path

import numpy as np
import psutil
import pye57

from backend import config

# E57 stores dates as seconds since the GPS start date (6 Jan 1980).
GPS_EPOCH = dt.datetime(1980, 1, 6)
PHOTO_TYPES = ("pinholeRepresentation", "sphericalRepresentation",
               "cylindricalRepresentation", "visualReferenceRepresentation")


def mb(n_bytes: float) -> str:
    return f"{n_bytes / 1024**2:,.0f} MB"


def text(node, field: str, default: str = "–") -> str:
    """Read an optional text field from an E57 node."""
    return node[field].value() if node.isDefined(field) else default


def scan_date(header) -> str:
    """Collection date of a scan, or '–' if the file does not store it."""
    try:
        seconds = header.acquisitionStart_dateTimeValue
    except Exception:
        return "–"
    if not seconds:
        return "–"
    return (GPS_EPOCH + dt.timedelta(seconds=seconds)).strftime("%Y-%m-%d %H:%M")


def list_scans(e57: pye57.E57) -> dict[str, int]:
    """Print every scan station; return {scan guid: scan number}."""
    print(f"\nScan stations: {e57.scan_count}")
    guids, total = {}, 0
    for i in range(e57.scan_count):
        header = e57.get_header(i)
        node = e57.data3d[i]
        x, y, z = (float(v) for v in header.translation)
        total += header.point_count
        guids[text(node, "guid")] = i
        print(f"  [{i}] {text(node, 'name'):<24} {header.point_count:>12,} points   "
              f"position ({x:7.2f}, {y:7.2f}, {z:6.2f}) m   collected {scan_date(header)}")
    print(f"  Total points: {total:,}")
    return guids


def photo_blob(image):
    """Find the photo inside an images2D entry: (type, blob node, extension, width, height)."""
    for kind in PHOTO_TYPES:
        if image.isDefined(kind):
            rep = image[kind]
            for field, ext in (("jpegImage", "jpg"), ("pngImage", "png")):
                if rep.isDefined(field):
                    width = rep["imageWidth"].value() if rep.isDefined("imageWidth") else 0
                    height = rep["imageHeight"].value() if rep.isDefined("imageHeight") else 0
                    return kind.replace("Representation", ""), rep[field], ext, width, height
    return None


def list_photos(e57: pye57.E57, scan_numbers: dict[str, int], extract: int, out_dir: Path) -> None:
    """Print every photo in the file; save the first `extract` of them as image files."""
    root = e57.image_file.root()
    images = root["images2D"] if root.isDefined("images2D") else None
    count = images.childCount() if images is not None else 0
    print(f"\nPhotos (images2D): {count}")
    if count == 0:
        print("  This file has NO photos. The 2D comparison will need photos from somewhere else.")
        return

    saved = 0
    for i, image in enumerate(images):
        found = photo_blob(image)
        station = scan_numbers.get(text(image, "associatedData3DGuid", ""), "?")
        if found is None:
            print(f"  [{i}] {text(image, 'name'):<24} (no JPEG/PNG data)")
            continue
        kind, blob, ext, width, height = found
        print(f"  [{i}] {text(image, 'name'):<24} {kind:<16} {width}x{height} px  "
              f"{mb(blob.byteCount()):>8}   station [{station}]")

        if saved < extract:
            data = np.zeros(blob.byteCount(), dtype=np.uint8)
            blob.read(data, 0, blob.byteCount())          # copy the photo bytes out of the E57
            out_dir.mkdir(parents=True, exist_ok=True)
            target = out_dir / f"{i:03d}_station{station}.{ext}"
            target.write_bytes(data.tobytes())
            saved += 1
    if saved:
        print(f"  Saved {saved} photo(s) to {out_dir}")


def read_one_scan(e57: pye57.E57, index: int) -> None:
    """Read all points of one scan and report time and memory (the heavy part)."""
    print(f"\nReading all points of scan [{index}]...")
    process = psutil.Process()
    start_mem, start = process.memory_info().rss, time.perf_counter()
    data = e57.read_scan(index, colors=True, ignore_missing_fields=True)
    seconds = time.perf_counter() - start
    points = len(data["cartesianX"])
    print(f"  {points:,} points in {seconds:.1f} s, memory +{mb(process.memory_info().rss - start_mem)}")
    print(f"  Fields: {', '.join(data.keys())}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect an E57 file (read-only).")
    parser.add_argument("path", type=Path, help="E57 file, e.g. data/scans/office_2023.e57")
    parser.add_argument("--extract", type=int, default=0, metavar="N", help="save the first N photos")
    parser.add_argument("--read-scan", type=int, metavar="I", help="also read all points of scan I")
    args = parser.parse_args()

    print(f"File: {args.path}  ({mb(args.path.stat().st_size)})")
    start = time.perf_counter()
    e57 = pye57.E57(str(args.path))                   # opens the file read-only
    try:
        scan_numbers = list_scans(e57)
        list_photos(e57, scan_numbers, args.extract, config.CACHE_DIR / "spike" / args.path.stem)
        if args.read_scan is not None:
            read_one_scan(e57, args.read_scan)
    finally:
        e57.close()
    print(f"\nDone in {time.perf_counter() - start:.1f} s, "
          f"memory in use {mb(psutil.Process().memory_info().rss)}")


if __name__ == "__main__":
    main()