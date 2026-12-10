"""Импорт дерева папок: изоляция библиотек, сохранение структуры и совместимость старых фото."""
import csv
import io

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import main, service
from app.storage import Store


@pytest.fixture
def library(tmp_path, monkeypatch):
    store = Store(tmp_path)
    monkeypatch.setattr(main, "store", store)
    return TestClient(main.app), store


def upload(client, path="", group="library", name="фото.jpg"):
    data = cv2.imencode(".jpg", np.full((80, 120, 3), 240, np.uint8))[1].tobytes()
    return client.post("/api/images", files={"files": (name, data, "image/jpeg")},
                       data={"group": group, "folder_path": path, "detect": "false"})


def test_nested_folders_and_same_filenames_survive_restart(library):
    client, store = library
    a = upload(client, "Исследование/Образец А/Ракурсы").json()["images"][0]
    b = upload(client, "Исследование/Образец Б/Ракурсы").json()["images"][0]
    assert a["id"] != b["id"]
    assert a["filename"] == b["filename"] == "фото.jpg"
    restored = Store(store.root)
    assert restored.get(a["id"])["folder_path"] == "Исследование/Образец А/Ракурсы"
    assert restored.get(b["id"])["folder_path"] == "Исследование/Образец Б/Ракурсы"
    assert restored.list_folders("library") == [
        "Исследование", "Исследование/Образец А", "Исследование/Образец А/Ракурсы",
        "Исследование/Образец Б", "Исследование/Образец Б/Ракурсы",
    ]
    images = client.get("/api/images", params={"group": "library"}).json()["images"]
    assert {i["folder_path"] for i in images} == {a["folder_path"], b["folder_path"]}


def test_empty_folders_merge_and_stay_after_last_photo_deleted(library):
    client, store = library
    paths = ["Серия/Пустая", "Серия/Снимки"]
    for _ in range(2):
        response = client.post("/api/folders", json={"group": "library", "paths": paths})
        assert response.status_code == 200
        assert response.json()["folders"] == ["Серия", *paths]
    image = upload(client, "Серия/Снимки").json()["images"][0]
    client.delete(f"/api/images/{image['id']}")
    assert Store(store.root).list_folders("library") == ["Серия", *paths]
    assert client.get("/api/folders", params={"group": "library"}).json()["folders"] == ["Серия", *paths]


def test_folders_are_scoped_to_browser_workspace(library):
    client, _ = library
    client.post("/api/folders", json={"group": "first", "paths": ["А/Б"]})
    upload(client, "В/Г", group="second")
    assert client.get("/api/folders", params={"group": "first"}).json()["folders"] == ["А", "А/Б"]
    assert client.get("/api/folders", params={"group": "second"}).json()["folders"] == ["В", "В/Г"]
    assert client.get("/api/folders", params={"group": "third"}).json()["folders"] == []


def test_delete_folder_removes_subtree_only_in_selected_library(library):
    client, store = library
    client.post("/api/folders", json={"group": "library", "paths": ["Серия/День 1/Пустая"]})
    removed = [upload(client, path).json()["images"][0]["id"] for path in ("Серия/День 1", "Серия/День 1/Кадры")]
    kept = [
        upload(client, "Серия/День 10").json()["images"][0]["id"],
        upload(client, "Серия/День 1", group="other").json()["images"][0]["id"],
    ]
    params = {"group": "library", "path": "Серия/День 1"}
    response = client.delete("/api/folders", params=params)
    assert response.status_code == 200
    assert set(response.json()["deleted_images"]) == set(removed)
    assert client.delete("/api/folders", params=params).json()["deleted_images"] == []
    restarted = Store(store.root)
    assert {item["id"] for item in restarted.list()} == set(kept)
    assert restarted.list_folders("library") == ["Серия", "Серия/День 10"]
    assert restarted.list_folders("other") == ["Серия", "Серия/День 1"]
    assert all(not (store.images_dir / image_id).exists() for image_id in removed)
    assert client.delete("/api/folders", params={"group": "library", "path": ""}).status_code == 422
    assert client.delete("/api/folders", params={"group": "library", "path": "Серия/../outside"}).status_code == 422


def test_delete_folder_rolls_back_if_tree_cannot_be_saved(library, monkeypatch):
    client, store = library
    image = upload(client, "Серия/Кадры").json()["images"][0]

    def failed_write(_folders):
        raise OSError("write failed")

    monkeypatch.setattr(store, "_write_folders", failed_write)
    with pytest.raises(OSError):
        store.delete_folder("library", "Серия")
    restarted = Store(store.root)
    assert restarted.original_path(image["id"]).is_file()
    assert restarted.list_folders("library") == ["Серия", "Серия/Кадры"]


@pytest.mark.parametrize("path", ["../outside", "/absolute", "A//B", "A/../B", "A/./B", "A/", "A\\B", "C:/file", "A/\0B"])
def test_bad_folder_path_rejected_atomically(library, path):
    client, store = library
    response = client.post("/api/folders", json={"group": "library", "paths": ["Valid", path]})
    assert response.status_code == 422
    assert store.list_folders("library") == []
    assert upload(client, path).status_code == 422
    assert store.list() == []


def test_root_upload_and_old_metadata_are_compatible(library):
    client, store = library
    image = upload(client).json()["images"][0]
    assert image["folder_path"] == ""
    meta = store.get(image["id"])
    del meta["folder_path"]  # JSON, записанный до появления папок
    store.save(meta)
    assert client.get(f"/api/images/{image['id']}").json()["folder_path"] == ""
    assert Store(store.root).list_folders("library") == []
    assert upload(client, "Folder", group="").status_code == 422


def test_multipart_relative_filename_does_not_duplicate_folder_in_name(library):
    client, _ = library
    image = upload(client, "Root/Subfolder", name="Root/Subfolder/photo.jpg").json()["images"][0]
    assert image["filename"] == "photo.jpg"
    assert image["folder_path"] == "Root/Subfolder"


def test_folder_path_is_preserved_in_csv(library):
    client, store = library
    image = upload(client, "Серия/Образец А").json()["images"][0]
    client.post(f"/api/images/{image['id']}/measurements", json={"points": [[10, 10], [40, 10], [40, 40]]})
    rows = list(csv.DictReader(io.StringIO(service.to_csv(service.export_rows(store)).decode("utf-8-sig")), delimiter=";"))
    assert rows[0]["Папка"] == "Серия/Образец А"
