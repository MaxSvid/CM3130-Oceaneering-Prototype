"""Picture comparison with OpenCV (plan §7.8).

Finds the areas that differ between a Before and an After photo taken from
the same viewpoint, and rates each area as a "major" or "small" change.

Limits (also in the docs): both photos must be taken from the same place;
lighting changes can show up as false changes; it shows WHERE something
changed, not WHETHER it was added or removed.
"""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

from backend import config

# Results are kept in memory, so the same pair is only computed once.
_cache: dict[tuple, dict] = {}


def _read(path: Path) -> np.ndarray:
    """Read an image file; OpenCV returns None instead of raising, so we check."""
    image = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"Could not read image: {path.name}")
    return image


def _prepare(image: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """Resize and blur, so tiny noise and JPEG artefacts are not counted as change."""
    resized = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
    k = config.CMP_BLUR
    return cv2.GaussianBlur(resized, (k, k), 0)


def _where(x: int, y: int, w: int, h: int, width: int, height: int) -> str:
    """Where a region is in the photo, in words: "bottom-left", "centre", "right side"..."""
    cx, cy = x + w / 2, y + h / 2
    col = "left" if cx < width / 3 else "right" if cx > 2 * width / 3 else "centre"
    row = "top" if cy < height / 3 else "bottom" if cy > 2 * height / 3 else "middle"
    if row == "middle":
        return "centre" if col == "centre" else f"{col} side"
    return f"{row} centre" if col == "centre" else f"{row}-{col}"


def compare_pictures(before_path: Path, after_path: Path) -> dict:
    """Compare two photos and return changed regions + a summary (plan §5.3)."""
    key = (str(before_path), before_path.stat().st_mtime,
           str(after_path), after_path.stat().st_mtime)
    if key in _cache:
        return _cache[key]

    # 1. Load; work at a capped width for speed. Both pictures get the After size.
    after = _read(after_path)
    before = _read(before_path)
    full_h, full_w = after.shape[:2]
    scale = min(1.0, config.CMP_MAX_WIDTH / full_w)
    w, h = round(full_w * scale), round(full_h * scale)

    # 2-3. Blur, then the difference per pixel and per colour channel (blue, green, red).
    #      We keep the LARGEST of the three, so a change of colour counts even when
    #      the brightness stays the same.
    channel_diff = cv2.absdiff(_prepare(before, (w, h)), _prepare(after, (w, h)))
    diff = channel_diff.max(axis=2)

    # 4. Pixels that changed "enough" become white (255) in a mask.
    mask = np.where(diff > config.CMP_THRESHOLD, 255, 0).astype(np.uint8)

    # 5. Clean the mask: "open" removes tiny specks, "close" + "dilate" join nearby pixels into blobs.
    small = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    large = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, small)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, large)
    mask = cv2.dilate(mask, small)

    # 6. Outline each blob. [-2] works with every OpenCV version's return format.
    contours = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[-2]

    total = w * h
    back = full_w / w                      # factor to scale coordinates back to the real photo
    kept = np.zeros_like(mask)
    regions = []
    for contour in contours:
        # 7. Size of the blob as % of the picture; skip tiny ones.
        area_pct = cv2.contourArea(contour) / total * 100
        if area_pct < config.CMP_MIN_AREA_PCT:
            continue
        blob = np.zeros_like(mask)
        cv2.drawContours(blob, [contour], -1, 255, thickness=cv2.FILLED)
        mean_diff = cv2.mean(diff, mask=blob)[0]
        kept |= blob
        major = area_pct >= config.CMP_MAJOR_AREA_PCT or mean_diff >= config.CMP_MAJOR_MEAN_DIFF

        # 8-9. Simple outline + box, scaled back to the original photo's pixels.
        outline = cv2.approxPolyDP(contour, 0.005 * cv2.arcLength(contour, True), True)
        x, y, bw, bh = cv2.boundingRect(contour)
        regions.append({
            "x": round(x * back), "y": round(y * back), "w": round(bw * back), "h": round(bh * back),
            "area_percent": round(area_pct, 2),
            "mean_diff": round(mean_diff, 1),
            "severity": "major" if major else "small",
            "polygon": [[round(px * back), round(py * back)] for px, py in outline[:, 0]],
        })

    # Biggest change first, numbered 1, 2, 3... and a sentence for each one.
    regions.sort(key=lambda r: r["area_percent"], reverse=True)
    for number, region in enumerate(regions, start=1):
        region["id"] = number
        where = _where(region["x"], region["y"], region["w"], region["h"], full_w, full_h)
        kind = "Major" if region["severity"] == "major" else "Small"
        region["description"] = f"{kind} change in the {where} of the photo ({region['area_percent']:.1f}% of the view)"

    changed = np.count_nonzero(kept) / total * 100
    result = {
        "image_size": {"width": full_w, "height": full_h},
        "summary": {
            "regions": len(regions),
            "major": sum(r["severity"] == "major" for r in regions),
            "small": sum(r["severity"] == "small" for r in regions),
            "changed_percent": round(changed, 1),
            "unchanged_percent": round(100 - changed, 1),
            "text": (f"{len(regions)} change{'s' if len(regions) != 1 else ''} found: "
                     f"{sum(r['severity'] == 'major' for r in regions)} major, "
                     f"{sum(r['severity'] == 'small' for r in regions)} small. "
                     f"{round(changed, 1)}% of the photo changed.")
                    if regions else "No changes found: the two photos look the same.",
        },
        "regions": regions,
    }
    _cache[key] = result
    return result