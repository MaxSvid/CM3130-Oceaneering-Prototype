"""Paths and tunable settings for the whole prototype

Everything that might need adjusting lives here, so no other file has
"magic numbers" hidden inside it.
"""
from pathlib import Path

# Folders: built from this file's location, so it works on any laptop
ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CACHE_DIR = DATA_DIR / "cache"
SCANS_DIR = DATA_DIR / "scans"
SURVEYS_FILE = DATA_DIR / "surveys.json"
FRONTEND_DIR = ROOT / "frontend"

# Uploads
MAX_UPLOAD_BYTES = 2 * 1024**3   # 2 GB per file
UPLOAD_CHUNK = 1024 * 1024       # stream to disk 1 MB at a time
MIN_FREE_DISK = 5 * 1024**3      # refuse uploads if less than 5 GB free

# Point clouds
VOXEL_SIZE = 0.03                # metres; raise to 0.05 if clouds are too heavy
MAX_POINTS = 3_000_000           # hard cap after downsampling

# Picture comparison
CMP_MAX_WIDTH = 1600             # resize pictures for speed/consistency
CMP_BLUR = 5                     # Gaussian kernel size (must be odd)
CMP_THRESHOLD = 30               # 0-255 grey difference counted as "changed"
CMP_MIN_AREA_PCT = 0.05          # ignore regions smaller than this % of the image
CMP_MAJOR_AREA_PCT = 1.0         # region >= this % of the image -> major
CMP_MAJOR_MEAN_DIFF = 60         # or mean difference >= this -> major


# Scan preparation (Step 4b)
OFFSETS_FILE = CACHE_DIR / "offsets.json"   # one shared centre per location, so surveys stay aligned
PHOTO_WEB_SIZE = 1600                       # station photos are resized to this many pixels (longest side)
PHOTO_JPEG_QUALITY = 88

# Survey photos uploaded with a survey (Step 7)
PICTURES_DIR = DATA_DIR / "pictures"
MAX_PICTURE_BYTES = 25 * 1024**2            # 25 MB per photo