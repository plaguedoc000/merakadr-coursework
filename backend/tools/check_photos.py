"""Воспроизводимый прогон на внешних данных. Не записывает ничего в библиотеку."""

import argparse
import hashlib
import io
import os
import tempfile
from collections import Counter
from pathlib import Path
import subprocess

import numpy as np
import tifffile
from fastapi.testclient import TestClient

ARCHIVE = "https://wsr.imagej.net/ij/nih-image/download/images/"
MICROGRAPHS = {
    "sem-after-913.jpg": (0.001, 224, "a6e638fb1d2fab05785690c35933875edf29d8c2cb262a8cf3c531fe354309fc"),
    "tem-after-1200.jpg": (0.00001, 194, "577e52356660c255152494bd15e370e5621f8188a9951abe85ee2f9bbbef15a8"),
    "fluo-after-1200.jpg": (0.1, 138, "a52e9b22cb8bb4007e7e526dad3875067362bc2f46a7232993243f42f8f0b5a3"),
}
PUBLIC = {
    **{
        name: ("https://www.scalebar.app/images/figure-" + name, values[2]) for name, values in MICROGRAPHS.items()
    },
    "gel.tiff": (
        ARCHIVE + "RAT.GEL(16-bit%20TIFF).tiff",
        "02e8d2f42be5a95253805ea53022e265d81222a22b9bd7efaa9206c24c12f66d",
    ),
    "tem.tiff": (
        ARCHIVE + "TEM%20filter%20sample.tiff",
        "083770b5554bcf44f25eaf9c0142d4ecdc22b1c6d97e04a63c337d36d70898f2",
    ),
    "coins.png": (
        "https://raw.githubusercontent.com/scikit-image/scikit-image/v0.24.0/skimage/data/coins.png",
        "f8d773fc9cfa6f4d8e5942dc34d0a0788fcaed2a4fefbbed0aef5398d7ef4cba",
    ),
    "pollen.png": (
        "https://upload.wikimedia.org/wikipedia/commons/c/c0/SEM_micrographs_of_pollen_grains_of_Dracocephalum_2.png",
        "ce7af38df5daa79d670aa68850c1171160614c9a88a417269c9e07806ddaf120",
    ),
}


def upload(client, name, data):
    response = client.post("/api/images", files={"files": (name, data)}, data={"reference": "smart"})
    response.raise_for_status()
    image = response.json()["images"][0]
    assert client.get(image["urls"]["original"]).content == data
    return image


def check_public(client, directory):
    for name, (url, digest) in PUBLIC.items():
        if directory:
            data = (directory / name).read_bytes()
        else:
            data = subprocess.check_output(["curl", "-fsSL", "--max-time", "30", url])
        assert hashlib.sha256(data).hexdigest() == digest, name
        image = upload(client, name, data)
        if name in MICROGRAPHS:
            length, pixels, _ = MICROGRAPHS[name]
            cal = image["calibration"]
            assert cal["reference"] == "scale_bar"
            assert np.isclose(cal["segment_mm"], length)
            assert abs(cal["segment_len_px"] - pixels) <= 1
            print(name, "OK")
            continue
        assert not image["calibration"], name
        path = "/api/images/" + image["id"]
        if name.endswith(".tiff"):
            raw = tifffile.imread(io.BytesIO(data), key=0)
            assert raw.dtype.itemsize * 8 == image["bit_depth"]
            res = client.post(path + "/measurements", json={"points": [[12, 14], [80, 14], [80, 92], [12, 92]]})
            res.raise_for_status()
            assert res.json()["intensity"][0]["raw_int_den"] == int(np.sum(raw[14:93, 12:81]))
        else:
            if name == "coins.png":
                params = {"point": [48.768, 44.238]}
            else:
                params = {"point": [5, 8], "box": [[5, 8], [200, 275]]}
            res = client.post(path + "/refine", json=params)
            res.raise_for_status()
            assert res.json() == client.post(path + "/refine", json=params).json()
            region = res.json()["regions"][0]
            x, y = np.ptp(region["points"], axis=0)
            if name == "coins.png":
                assert 35 < x < 55 and 30 < y < 50
            else:
                assert 115 < x < 190 and 180 < y < 265
            assert client.post(path + "/measurements", json=region).json()["area_mm2"] is None
        print(name, "OK")


def check_grid_series(client, images, points_file):
    import json
    from shapely import Polygon
    from app.main import store
    from app import segmentation

    points = json.loads(points_file.read_text())
    if not 2 <= len(points) == len(images):
        raise ValueError("Для каждого снимка с сеткой нужна одна точка в долях кадра")
    records = []
    for image, (x, y) in zip(images, points):
        url = "/api/images/" + image["id"]
        body = {"point": [x * image["width"], y * image["height"]]}
        response = client.post(url + "/refine", json=body)
        response.raise_for_status()
        assert response.json() == client.post(url + "/refine", json=body).json()
        candidate = response.json()["regions"][0]
        client.post(url + "/measurements", json=candidate).raise_for_status()
        records.append(store.get(image["id"]))
    print("Повторяемость клика", len(records))
    for n in range(1, min(4, len(records))):
        model = segmentation.train(store, records[:n])
        scores = []
        for meta in records[n:]:
            prediction, _ = segmentation.predict(store, meta, model)
            a = Polygon(meta["measurements"][0]["points"])
            b = Polygon(prediction[0]["points"])
            scores.append(round(a.intersection(b).area / a.union(b).area, 3))
        print("Примеров", n, "IoU внешних контуров относительно клика", scores)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--originals", type=Path, help="Локальная копия каталога images")
    parser.add_argument(
        "--grid-points", type=Path, help="JSON с нормированными координатами кликов для снимков с сеткой"
    )
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--public", action="store_true", help="Скачать семь контрольных файлов")
    source.add_argument("--samples", type=Path, help="Использовать уже скачанные файлы")
    args = parser.parse_args()
    if not (args.public or args.samples or args.originals):
        parser.error("Нужен хотя бы один источник")
    if args.grid_points and not args.originals:
        parser.error("--grid-points требует --originals")
    with tempfile.TemporaryDirectory() as work:
        os.environ["ONESCALE_DATA_DIR"] = work
        from app.main import app

        client = TestClient(app)
        if args.originals:
            counts = Counter()
            grids = []
            for f in sorted(args.originals.glob("*/original.*")):
                image = upload(client, "sample" + f.suffix, f.read_bytes())
                cal = image["calibration"] or {}
                counts[cal.get("reference") or cal.get("kind") or "unscaled"] += 1
                if cal.get("reference") == "grid":
                    grids.append(image)
                if cal.get("reference") == "ruler" and cal.get("label"):
                    counts["ruler_with_label"] += 1
            if not counts:
                raise ValueError("Исходники не найдены")
            print(dict(counts))
            if args.grid_points:
                check_grid_series(client, grids, args.grid_points)
        if args.public or args.samples:
            check_public(client, args.samples)


if __name__ == "__main__":
    main()
