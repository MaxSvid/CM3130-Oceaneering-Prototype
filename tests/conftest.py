"""Shared test setup: every test gets its OWN copy of surveys.json.

Tests may add or delete surveys. Working on a temporary copy means the real
data/surveys.json is never changed by running the tests.
"""
import shutil

import pytest
from fastapi.testclient import TestClient

from backend import config
from main import app


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    shutil.copy(config.SURVEYS_FILE, tmp_path / "surveys.json")
    (tmp_path / "pictures").mkdir()
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "SURVEYS_FILE", tmp_path / "surveys.json")
    return tmp_path


@pytest.fixture
def client(data_dir):
    return TestClient(app)