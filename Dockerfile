# Story Vision: one container with the FastAPI backend and the frontend files.
# Build:  docker compose build        Run:  docker compose up

# ---- 1. Base: a small Linux with Python 3.13 (same version as pyproject.toml) ----
FROM python:3.13-slim

# uv, the same tool you use on your laptop, copied in from its official image
COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /uvx /bin/

# Python settings for containers:
#  - UV_COMPILE_BYTECODE: pre-compile .py files, so the app starts faster
#  - UV_LINK_MODE=copy:   copy packages into the venv (no hard links across layers)
#  - PYTHONUNBUFFERED:    print() / logs appear straight away in "docker compose logs"
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app

# ---- 2. Libraries first (this layer is cached until pyproject.toml or uv.lock change) ----
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# ---- 3. Our code (changes often, so it comes last: rebuilds take seconds) ----
COPY main.py ./
COPY backend ./backend
COPY frontend ./frontend

# ---- 4. Run as a normal user, not root (if someone broke in, they could not change the system) ----
RUN useradd --create-home --uid 1000 app \
 && mkdir -p /app/data \
 && chown -R app:app /app/data
USER app

# data/ (surveys.json, scans, pictures, cache) lives OUTSIDE the image, in a volume:
# see compose.yaml. Rebuilding the image never deletes uploaded surveys.
VOLUME ["/app/data"]

EXPOSE 8000

# Docker checks every 30 s that the app answers; "docker ps" then shows (healthy)
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')" || exit 1

# ONE worker on purpose: the file lock for surveys.json and the "one preparation
# at a time" lock only work inside one process.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]