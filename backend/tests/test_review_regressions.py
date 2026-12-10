"""Регрессионные тесты на ошибки безопасности, устойчивости, потокобезопасности и геометрии."""
import csv
import io
import math
import zipfile

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import config, main, service
from app.detection import detect_marker
from app.errors import AppError
from app.geometry import build_calibration, measure_polygon, shape_to_polygon
from app.routers import auth
from app.sessions import Sessions
from app.storage import Store


@pytest.fixture
def isolated(tmp_path, monkeypatch):
    store = Store(tmp_path)
    monkeypatch.setattr(main, "store", store)
    return TestClient(main.app), store


def _jpg(w=200, h=160):
    return cv2.imencode(".jpg", np.full((h, w, 3), 240, np.uint8))[1].tobytes()


def test_patch_filename_sanitized_and_zip_has_no_traversal(isolated):
    client, _ = isolated
    up = client.post("/api/images", files=[("files", ("ok.jpg", _jpg(), "image/jpeg"))], data={"detect": "false"})
    img = up.json()["images"][0]
    img_id = img["id"]

    # Пустое имя и спец-сегменты отклоняются
    for bad in ("   ", "..", ".", "../"):
        r = client.patch(f"/api/images/{img_id}", json={"filename": bad})
        assert r.status_code == 422 and r.json()["detail"]["code"] == "BAD_FILENAME"

    # Попытка path traversal очищается до безопасного базового имени
    patched = client.patch(f"/api/images/{img_id}", json={"filename": "../../evil/sample.jpg"})
    assert patched.status_code == 200
    assert patched.json()["filename"] == "sample.jpg"

    client.put(f"/api/images/{img_id}/calibration", json={"corners": [[10, 10], [60, 10], [60, 60], [10, 60]]})
    client.post(f"/api/images/{img_id}/measurements", json={"points": [[80, 20], [140, 20], [140, 80], [80, 80]]})

    zr = client.get("/api/export.zip", params={"image_ids": img_id})
    assert zr.status_code == 200
    names = zipfile.ZipFile(io.BytesIO(zr.content)).namelist()
    assert all(".." not in n and not n.startswith("/") for n in names)
    assert "standardized/sample_std.jpg" in names


def test_csv_neutralizes_formula_injection(isolated):
    client, _ = isolated
    up = client.post("/api/images", files=[("files", ("=SUM(A1).jpg", _jpg(), "image/jpeg"))],
                     data={"detect": "false", "group": "sec", "folder_path": "+folder"})
    img_id = up.json()["images"][0]["id"]
    client.put(f"/api/images/{img_id}/calibration", json={"corners": [[10, 10], [60, 10], [60, 60], [10, 60]]})
    client.post(f"/api/images/{img_id}/measurements", json={"points": [[80, 20], [140, 20], [140, 80], [80, 80]]})

    resp = client.get("/api/export.csv", params={"image_ids": img_id})
    rows = list(csv.reader(io.StringIO(resp.content.decode("utf-8-sig")), delimiter=";"))
    assert rows[1][0] == "'=SUM(A1).jpg"
    assert rows[1][6] == "'+folder"


def test_ellipse_rejects_non_finite_parameters():
    for bad in (
        {"cx": float("nan"), "cy": 50, "rx": 10, "ry": 10},
        {"cx": 50, "cy": 50, "rx": float("inf"), "ry": 10},
        {"cx": 50, "cy": 50, "rx": 10, "ry": 10, "angle_deg": float("nan")},
    ):
        with pytest.raises(AppError) as exc:
            shape_to_polygon("ellipse", ellipse=bad)
        assert exc.value.code == "BAD_ELLIPSE"


def test_measure_polygon_with_perspective_off_survives_horizon_crossing_homography():
    cal = build_calibration([[10, 10], [60, 10], [60, 60], [10, 60]], perspective="off")
    # Подставляем вырожденную гомографию (горизонт проходит прямо через x = 100)
    cal["homography"] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.01, 0.0, -1.0]]
    poly = np.array([[100.0, 20.0], [150.0, 20.0], [150.0, 70.0], [100.0, 70.0]])
    res = measure_polygon(cal, poly)
    assert res["method"] == "scale"
    assert res["area_mm2"] == pytest.approx(100.0, rel=1e-4)
    assert res["area_mm2_perspective"] is None


def test_ensemble_uncertainty_skips_degenerate_member():
    cal = build_calibration([[10, 10], [60, 10], [60, 60], [10, 60]], perspective="on")
    cal["pose_ensemble"] = [
        {"kind": "corner", "w": 1.0, "H": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.01, 0.0, -1.0]]},
    ]
    poly = np.array([[100.0, 20.0], [150.0, 20.0], [150.0, 70.0], [100.0, 70.0]])
    res = measure_polygon(cal, poly)
    assert math.isfinite(res["uncertainty_pct"])
    assert res["area_mm2"] == pytest.approx(100.0, rel=1e-4)


def test_store_survives_corrupted_folders_json_and_isolates_meta(tmp_path):
    (tmp_path / "folders.json").write_text("{corrupt", encoding="utf-8")
    store = Store(tmp_path)
    assert store.list_folders("any") == []

    meta, _ = store.add_image("a.jpg", _jpg(), group="g")
    fetched = store.get(meta["id"])
    fetched["filename"] = "mutated_outside_lock.jpg"
    assert store.get(meta["id"])["filename"] == "a.jpg"


def test_sessions_survives_corrupted_json(tmp_path):
    p = tmp_path / "sessions.json"
    p.write_text('["not", "a", "dict"]', encoding="utf-8")
    s = Sessions(p, 7)
    assert s.get("anything") is None
    tok = s.create({"id": "u1", "name": "Test"})
    assert s.get(tok) == {"id": "u1", "name": "Test"}


def test_auth_cookie_respects_forwarded_https_proto(monkeypatch):
    monkeypatch.setattr(config, "FLIDA_CLIENT_ID", "cid")
    monkeypatch.setattr(auth, "flida_userinfo", lambda _: {"sub": "u1", "nickname": "User"})
    c = TestClient(main.app)
    r = c.post("/api/auth/flida", json={"access_token": "tok"}, headers={"X-Forwarded-Proto": "https"})
    assert r.status_code == 200
    assert "secure" in r.headers["set-cookie"].lower()


def test_detect_tiny_image_returns_not_found():
    for shape in ((1, 1, 3), (8, 8, 3)):
        res = detect_marker(np.zeros(shape, np.uint8))
        assert res["found"] is False


def test_photo_date_handles_mixed_naive_and_aware_timestamps():
    meta = {
        "created_at": "2026-10-16T10:00:00",
        "measurements": [
            {"created_at": "2026-10-16T12:00:00+00:00"},
            {"created_at": "2026-10-16T11:00:00"},
        ],
    }
    assert service._photo_date(meta) == "2026-10-16T12:00:00+00:00"
