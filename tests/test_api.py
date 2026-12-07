def test_health_returns_ok(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_surveys_returns_two_sorted_oldest_first(client):
    data = client.get("/api/surveys").json()
    dates = [s["date"] for s in data["surveys"]]
    assert dates == ["2023-12-05", "2026-11-01"]
    assert "Office · Level 1" in data["locations"]


def test_surveys_filter_by_location(client):
    data = client.get("/api/surveys", params={"location": "Office · Level 2"}).json()
    assert data["surveys"] == []


def test_get_one_survey(client):
    response = client.get("/api/surveys/2023")
    assert response.status_code == 200
    assert response.json()["label"] == "Before"


def test_unknown_survey_is_404(client):
    assert client.get("/api/surveys/nope").status_code == 404

# Seed surveys point to pictures/before.jpg, which does not exist yet.
def test_picture_missing_file_is_404(client):
    assert client.get("/api/surveys/2023/picture").status_code == 404


def test_picture_is_served_when_file_exists(client, data_dir):
    (data_dir / "pictures" / "before.jpg").write_bytes(b"fake-jpeg")
    response = client.get("/api/surveys/2023/picture")
    assert response.status_code == 200
    assert response.content == b"fake-jpeg"