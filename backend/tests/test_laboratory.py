import csv
import io
import json
import shutil
import subprocess
import time
import zipfile

import cv2
import numpy as np
import pytest
import tifffile
from fastapi.testclient import TestClient
from shapely import Polygon

from app import main, references
from app.frames import PAGES
from app.geometry import apply_transform, build_segment_calibration
from app.lattice import detect_grid
from app.morphometry import measure
from app.scientific import read_tiff
from app.storage import Store


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(main, "store", Store(tmp_path))
    return TestClient(main.app)


def rect(x, y, w, h):
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]


def add(client, img, **params):
    name, data = (
        ("test.tiff", img) if isinstance(img, bytes) else ("a.png", cv2.imencode(".png", img)[1].tobytes())
    )
    res = client.post("/api/images", files={"files": (name, data)}, data={"detect": False, **params})
    assert res.status_code == 200, res.text
    return res.json()["images"][0]


def tiff(a, **kwargs):
    f = io.BytesIO()
    tifffile.imwrite(f, a, **kwargs)
    return f.getvalue()


@pytest.mark.parametrize(
    "dtype,channels", [(np.uint8, 1), (np.uint16, 1), (np.uint8, 3), (np.uint16, 3), (np.uint16, 4)]
)
def test_bit_exact_after_restart(client, tmp_path, dtype, channels):
    data = np.random.default_rng(42).integers(0, np.iinfo(dtype).max, (513, 1050, channels), dtype=dtype).squeeze()
    original = tiff(data, compression="lzw", byteorder=">")
    image = add(client, original)
    assert image["bit_depth"] == np.dtype(dtype).itemsize * 8
    assert not image["has_more_pages"]
    assert client.get(image["urls"]["original"]).content == original
    assert client.get(image["urls"]["file"]).headers["content-type"] == "image/png"
    stored = Store(tmp_path)
    raw, _ = read_tiff(stored.original_path(image["id"]))
    np.testing.assert_array_equal(raw, data)
    roi = client.post("/api/images/" + image["id"] + "/measurements", json={"points": rect(0, 0, 9, 9)}).json()
    assert roi["area_mm2"] is None
    assert len(roi["intensity"]) == channels
    for i, metrics in enumerate(roi["intensity"]):
        ch = data[:10, :10].reshape(-1, channels)[:, i]
        assert metrics["count"] == 100
        assert metrics["raw_int_den"] == int(ch.sum())
        assert metrics["mean"] == pytest.approx(ch.mean())
        assert metrics["std"] == pytest.approx(ch.std())
        assert metrics["median"] == np.median(ch)


def test_tiff_orientation_stack_and_unsupported(client):
    arr = np.arange(600, dtype=np.uint16).reshape(20, 30)
    raw, _ = read_tiff(tiff(arr, extratags=[(274, "H", 1, 6, False)]))
    np.testing.assert_array_equal(raw, np.rot90(arr, -1))
    stack = add(client, tiff(np.stack([arr, arr]), photometric="minisblack"))
    assert stack["has_more_pages"]
    for payload in [tiff(arr.astype(np.float32)), b"II*\0bad", cv2.imencode(".png", arr)[1].tobytes()]:
        assert client.post("/api/images", files={"files": ("invalid.tif", payload)}).status_code == 415


def test_native_segmentation_sees_lsb(client):
    data = np.full((220, 300), 34560, np.uint16)
    data[60:160, 50:250] += 1
    data[0, :2] = [0, 65535]  # 8-bit display collapses both shades to the same value
    img = add(client, tiff(data))
    url = f"/api/images/{img['id']}"
    region = client.post(url + "/refine", json={"point": [100, 120]}).json()["regions"][0]
    assert Polygon(region["points"]).area == pytest.approx(20000, rel=0.03)


def test_morphometry_net_area_nested_island_and_exports(client):
    image = add(client, np.zeros((260, 350), np.uint8))
    url = f"/api/images/{image['id']}"
    client.put(url + "/calibration", json={"segment": [[20, 0], [220, 0]], "segment_mm": 20})
    body = dict(points=rect(10, 10, 200, 100), holes=[rect(40, 40, 40, 40), rect(50, 50, 20, 20)])
    m = client.post(url + "/measurements", json=body).json()
    for key, v in dict(
        gross_area_mm2=200,
        area_mm2=188,
        holes_area_mm2=12,
        holes_pct=6,
        perimeter_mm=84,
        holes_count=1,
        area_px=18800,
        feret_max_mm=500**0.5,
        feret_min_mm=10,
        bbox_width_mm=20,
        bbox_height_mm=10,
        solidity=0.94,
        circularity=4 * np.pi * 188 / 84**2,
    ).items():
        assert m[key] == pytest.approx(v), key
    assert m["aspect_ratio"] == pytest.approx(m["ellipse_major_mm"] / m["ellipse_minor_mm"])
    assert m["roundness"] == pytest.approx(1 / m["aspect_ratio"])
    assert m["area_mm2_scale_only"] == pytest.approx(188)
    assert client.get(url).json()["measurements"][0]["holes"] == body["holes"]
    z = zipfile.ZipFile(io.BytesIO(client.get("/api/export.zip").content))
    assert json.loads(z.read("report.json"))["images"][0]["measurements"][0]["holes_count"] == 1
    row = next(csv.DictReader(io.StringIO(z.read("measurements.csv").decode("utf-8-sig")), delimiter=";"))
    assert row["Отверстия, %"] == "6"
    path = url + "/measurements/" + m["id"]
    for holes in [[rect(0, 0, 20, 20)], [rect(30, 40, 20, 20), rect(40, 40, 40, 40)], [rect(10, 10, 50, 50)]]:
        assert client.patch(path, json={"holes": holes}).status_code == 422
    assert client.patch(path, json={"holes": []}).json()["area_mm2"] == pytest.approx(200)


def test_feret_matches_independent_calipers():
    rng = np.random.default_rng(42)
    cal = build_segment_calibration([[0, 0], [100, 0]], 100)
    for _ in range(25):
        shape = Polygon(rng.random((30, 2)) * 100).convex_hull
        hull = np.asarray(shape.exterior.coords)[:-1]
        m = measure(cal, hull, [])
        directions = np.roll(hull, -1, axis=0) - hull
        normals = (
            np.column_stack([-directions[:, 1], directions[:, 0]]) / np.linalg.norm(directions, axis=1)[:, None]
        )
        assert m["feret_min_mm"] == pytest.approx(np.ptp(normals @ hull.T, axis=1).min())
        assert m["feret_max_mm"] == pytest.approx(
            np.linalg.norm(hull[None, :, :] - hull[:, None, :], axis=2).max()
        )


@pytest.mark.parametrize("step", [7, 12, 16, 20, 30])
def test_perspective_grid(step):
    gray = np.full((640, 800), 242, np.uint8)
    gray[:, ::step] = 90
    gray[::step, :] = 90
    cv2.circle(gray, (400, 320), 100, 45, -1)
    M = cv2.getPerspectiveTransform(
        np.float32(rect(0, 0, 800, 640)), np.float32([[70, 35], [680, 60], [760, 590], [0, 610]])
    )
    cal = detect_grid(cv2.warpPerspective(gray, M, (800, 640), borderValue=250))
    assert cal["reference"] == "grid" and cal["perspective_used"]
    for x, y in [(100, 100), (500, 350)]:
        points = apply_transform(M, np.array(rect(x, y, 160, 130)))
        assert measure(cal, points, [])["area_mm2"] == pytest.approx(160 * 130 / step**2, rel=0.04)


@pytest.mark.parametrize("paper", PAGES)
def test_frame_pdf_roundtrip(client, paper):
    response = client.get("/api/frame.pdf", params={"paper": paper})
    assert response.content.startswith(b"%PDF")
    if not shutil.which("pdftoppm"):
        pytest.skip("Растрирование PDF требует Poppler")
    raw = subprocess.check_output(["pdftoppm", "-singlefile", "-r", "110", "-gray", "-"], input=response.content)
    frame = cv2.imdecode(np.frombuffer(raw, np.uint8), 0)
    image = add(client, frame, detect=True, reference="smart")
    cal = image["calibration"]
    assert cal["reference"] == "frame" and cal["paper"] == paper
    assert cal["px_per_mm"] == pytest.approx(110 / 25.4, rel=0.005)


@pytest.mark.parametrize("text,mm", [("50 um", 0.05), ("200 nm", 0.0002), ("0.2 mm", 0.2)])
def test_real_ocr_of_rendered_bar(client, text, mm):
    gray = np.full((480, 640), 20, np.uint8)
    cv2.rectangle(gray, (390, 420), (589, 426), 255, -1)
    cv2.putText(gray, text, (431, 405), 0, 1, 255, 2)
    image = add(client, gray, detect=True, reference="smart")
    cal = image["calibration"]
    assert cal["reference"] == "scale_bar" and cal["segment_mm"] == pytest.approx(mm)
    assert cal["px_per_mm"] == pytest.approx(200 / mm)
    assert references.parse_label("20 мкм") == 0.02
    assert references.parse_label("10 μm") == 0.01
    assert references.parse_label("100 нм") == pytest.approx(1e-4)
    assert references.parse_label("100") is None


@pytest.mark.parametrize("ticks", [5, 10, 20])
@pytest.mark.parametrize("angle", [0, 90, -30])
def test_ruler_digit_spacing(client, ticks, angle):
    gray = np.full((800, 800), 255, np.uint8)
    for i in range(61):
        x = 75 + i * 10
        cv2.rectangle(gray, (x, 450), (x + 3, 490 if i % ticks == 0 else 473), 0, -1)
        if i % ticks == 0:
            cv2.putText(gray, str(i // ticks), (x - 8, 518), 0, 0.8, 0, 2)
    transform = cv2.getRotationMatrix2D((400, 400), angle, 1)
    rotated = cv2.warpAffine(gray, transform, (800, 800), borderValue=255)
    cal = add(client, rotated, detect=True, reference="smart")["calibration"]
    assert cal["reference"] == "ruler" and cal["ticks"] >= 40
    assert cal["px_per_mm"] == pytest.approx(ticks, rel=0.01)
    assert cal["pitch_mm"] == pytest.approx(10 / ticks)
    assert len(cal["label"]) >= 3


def test_blank_rejection(client):
    blank = add(client, np.full((300, 800), 255, np.uint8), detect=True, reference="smart")
    assert not blank["calibration"]
    assert client.post(f"/api/images/{blank['id']}/detect", json={"reference": "grid"}).status_code == 422


def sample(x=160):
    img = np.full((320, 400, 3), 225, np.uint8)
    cv2.circle(img, (x, 160), 70, (32, 63, 156), -1)
    cv2.circle(img, (x + 25, 160), 19, (225, 225, 225), -1)
    return img


def test_refine_plus_minus_box_and_determinism(client):
    img = sample()
    url = "/api/images/" + add(client, img)["id"] + "/refine"

    def refine(**kw):
        r = client.post(url, json=kw)
        assert r.status_code == 200, r.text
        return r.json()["regions"][0]

    first = refine(point=[140, 160])
    assert len(first["holes"]) == 1
    assert first == refine(point=[140, 160])
    box = refine(point=[70, 70], box=[[70, 70], [250, 250]])
    assert Polygon(box["points"]).area == pytest.approx(np.pi * 70**2, rel=0.04)
    cut = refine(point=[185, 160], mode="subtract", current=first["points"])
    assert len(cut["holes"]) == 1
    restored = refine(point=[185, 160], mode="add", current=cut["points"], holes=cut["holes"], detect_holes=False)
    assert Polygon(restored["points"], restored["holes"]).area > Polygon(cut["points"], cut["holes"]).area + 800
    assert client.post(url, json={"point": [400, 400]}).status_code == 422


def run_job(client, **request):
    r = client.post("/api/batches", json=request)
    assert r.status_code == 202, r.text
    path = "/api/batches/" + r.json()["id"]
    for _ in range(1200):
        data = client.get(path).json()
        if data["state"] in ("finished", "failed", "cancelled"):
            return data
        time.sleep(0.025)
    pytest.fail("Пакет не завершён")


@pytest.mark.parametrize("n", [1, 2, 3])
def test_folder_batch_preset_review_and_protection(client, n):
    ids = [add(client, sample(x), group="lab", folder_path="trial/A")["id"] for x in [110, 135, 150, 230, 260]]
    examples = ids[:n]
    for i in examples:
        url = "/api/images/" + i
        region = client.post(url + "/refine", json={"point": [100, 160]}).json()["regions"][0]
        assert client.post(url + "/measurements", json=region).status_code == 200
    preset = dict(name="Test", width=400, height=320, px_per_mm=10)
    other = add(client, sample()[:250], group="lab")["id"]
    job = run_job(client, examples=examples, targets=ids[3:] + [other], preset=preset)
    assert job["updated"] == ids[3:] and job["done"] == 3 and list(job["errors"]) == [other], job
    assert not client.get("/api/images/" + other).json()["calibration"]
    for i, x in zip(ids[3:], [230, 260]):
        url = "/api/images/" + i
        m = client.get(url).json()["measurements"][0]
        assert m["area_mm2"] == pytest.approx(np.pi * (70**2 - 19**2) / 100, rel=0.05)
        assert Polygon(m["points"]).centroid.x == pytest.approx(x, abs=1)
        assert m["origin"] == "series" and not m["manual"]
        assert client.put(url + "/review", json={"status": "rejected"}).status_code == 422
        assert (
            client.put(url + "/review", json={"status": "rejected", "reason": "блик"}).json()["reason"] == "блик"
        )
        assert client.put(url + "/review", json={"status": "approved"}).is_success
        assert client.patch(url + "/measurements/" + m["id"], json={"holes": []}).json()["manual"]
        assert not client.get(url).json()["review"]
    assert client.put("/api/images/" + ids[0] + "/review", json={"status": "approved"}).status_code == 422
    repeated = run_job(client, examples=examples, targets=ids[3:])
    assert not repeated["updated"] and len(repeated["errors"]) == 2
    assert client.post("/api/batches", json={"examples": ids[:4], "targets": [other]}).status_code == 422
    assert client.post("/api/batches", json={"examples": examples, "targets": examples}).status_code == 422
    assert client.put("/api/images/" + other + "/calibration", json={"preset": preset}).status_code == 422
    assert (
        client.put("/api/images/" + ids[0] + "/calibration", json={"preset": preset}).json()["calibration"][
            "label"
        ]
        == "Test"
    )


def test_100_frame_series(client):
    def make(x):
        return add(client, sample(x)[60:260, :], group="lab", folder_path="run")["id"]

    example = make(150)
    url = "/api/images/" + example
    region = client.post(url + "/refine", json={"point": [135, 100]}).json()["regions"][0]
    client.post(url + "/measurements", json=region).raise_for_status()
    targets = [make(x) for x in range(125, 225)]
    job = run_job(
        client, examples=[example], targets=targets, preset=dict(name="fixed", width=400, height=200, px_per_mm=10)
    )
    assert job["updated"] == targets and job["errors"] == {}
    for x, image_id in enumerate(targets, 125):
        meta = main.store.get(image_id)
        assert meta["review"]["status"] == "pending"
        (rec,) = meta["measurements"]
        p = Polygon(rec["points"], rec["holes"])
        assert p.centroid.x == pytest.approx(x - 25 * 19**2 / (70**2 - 19**2), abs=1)
        assert p.area == pytest.approx(np.pi * (70**2 - 19**2), rel=0.05)


def test_batch_cancel_and_owner_isolation(client, monkeypatch):
    from app import batches
    from threading import Event

    started, finish = Event(), Event()
    process = batches._process

    def pause(*args):
        started.set()
        assert finish.wait(10)
        process(*args)

    monkeypatch.setattr(batches, "_process", pause)
    ids = [add(client, sample())["id"] for _ in range(3)]
    payload = {"targets": ids, "preset": dict(name="fixed", width=400, height=320, px_per_mm=10)}
    main.store.update(ids[0], owner_id="someone")
    assert client.post("/api/batches", json=payload).status_code == 401
    url = "/api/images/" + ids[0]
    assert client.post(url + "/refine", json={"point": [100, 100]}).status_code == 401
    assert client.put(url + "/review", json={"status": "pending"}).status_code == 401
    payload["targets"] = ids[1:]
    job = client.post("/api/batches", json=payload).json()
    path = "/api/batches/" + job["id"]
    try:
        assert started.wait(5)
        with monkeypatch.context() as other:
            other.setattr(main.auth, "current_user", lambda r: {"id": "other"})
            assert client.delete(path).status_code == 404
            assert client.get(path).status_code == 404
        assert client.delete(path).json()["state"] == "stopping"
    finally:
        finish.set()
    for _ in range(100):
        data = client.get(path).json()
        if data["state"] == "cancelled":
            break
        time.sleep(0.025)
    assert data["state"] == "cancelled" and data["updated"] == [ids[1]]
    assert not main.store.get(ids[2])["calibration"]


def test_missing_scale_on_upload_does_not_duplicate_image(client):
    meta = add(client, sample(), detect=True, reference="grid")
    assert not meta["calibration"]
    assert meta["detection"]["warnings"][0]["code"] == "REFERENCE_NOT_FOUND"
    assert len(main.store.list()) == 1


def test_small_cache_and_planar_tiff(client, monkeypatch):
    from app import config

    monkeypatch.setattr(config, "CACHE_MB", 1)
    arr = np.arange(3 * 600 * 700, dtype=np.uint16).reshape(3, 600, 700)
    original = tiff(arr, photometric="rgb", planarconfig="separate")
    image = add(client, original)
    assert image["id"] not in main.store._cache
    raw, _ = read_tiff(original)
    np.testing.assert_array_equal(raw, np.moveaxis(arr, 0, -1))
    assert main.store.load_bgr(image["id"]).shape == (600, 700, 3)


def test_integrated_density_holes_and_scale_update(client):
    data = np.full((300, 400), 32123, dtype=np.uint16)
    data[60:90, 60:90] = 100
    image = add(client, tiff(data))
    path = "/api/images/" + image["id"]
    payload = dict(points=rect(20, 20, 100, 100), holes=[rect(59, 59, 31, 31)])
    rec = client.post(path + "/measurements", json=payload).json()
    ch = rec["intensity"][0]
    assert ch["mean"] == 32123 and "int_den" not in ch
    assert ch["count"] == 101**2 - 30**2
    for length in [1, 0.00001]:
        cal = client.put(path + "/calibration", json={"segment": [[20, 0], [120, 0]], "segment_mm": length}).json()
        row = cal["measurements"][0]
        ch = row["intensity"][0]
        assert row["area_mm2"] == pytest.approx(0.9039 * length**2, rel=1e-5, abs=1e-20)
        assert ch["int_den"] == pytest.approx(32123 * row["area_mm2"])
        response = client.get("/api/export.csv?extended=true&decimal=.")
        exported = next(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig")), delimiter=";"))
        assert int(exported["Y · RawIntDen"]) == ch["raw_int_den"]
        assert float(exported["Y · IntDen, ед.·мм²"].replace(",", ".")) == pytest.approx(ch["int_den"])


@pytest.mark.parametrize(
    "scale,label", [(0.06, "1 м"), (8, "1 см"), (80, "1 мм"), (80000, "1 мкм"), (19400000, "2 нм")]
)
def test_export_scalebar(scale, label):
    from app.standardize import scale_bar_length

    pixels, name = scale_bar_length(scale, 80)
    assert 30 <= pixels <= 80 and name == label


def test_signed_tiff_and_bad_correction(client):
    payload = tiff(np.ones((100, 100), np.int16))
    assert client.post("/api/images", files={"files": ("signed.tif", payload)}).status_code == 415
    image = add(client, sample())
    path = "/api/images/" + image["id"]
    assert client.post(path + "/refine", json={"point": [90, 120], "mode": "subtract"}).status_code == 422
    assert (
        client.post(
            path + "/measurements", json={"points": [[0, 0], [50, 0], [25, 25], [50, 50], [0, 50], [25, 25]]}
        ).status_code
        == 422
    )


def test_hierarchical_millimeter_paper_does_not_alias_to_5mm():
    w, h, pitch = 1600, 1200, 10
    canvas = np.full((h, w), 240, dtype=np.uint8)
    for k in range(w // pitch + 1):
        x = k * pitch
        if x < w:
            cv2.line(canvas, (x, 0), (x, h), 120 if k % 10 == 0 else (165 if k % 5 == 0 else 205), 2 if k % 10 == 0 else 1)
    for k in range(h // pitch + 1):
        y = k * pitch
        if y < h:
            cv2.line(canvas, (0, y), (w, y), 120 if k % 10 == 0 else (165 if k % 5 == 0 else 205), 2 if k % 10 == 0 else 1)
    M = cv2.getPerspectiveTransform(
        np.float32([[0, 0], [w, 0], [w, h], [0, h]]),
        np.float32([[80, 50], [w - 60, 70], [w - 20, h - 40], [40, h - 20]]),
    )
    tilted = cv2.GaussianBlur(cv2.warpPerspective(canvas, M, (w, h), borderValue=235), (3, 3), 0.6)
    cal = detect_grid(tilted, pitch_mm=1.0)
    assert cal is not None
    # Не должен «залипать» на 5-мм (~46.5 пикс/мм) или 10-мм (~93 пикс/мм) деления
    assert 8.5 < cal["px_per_mm"] < 10.2
