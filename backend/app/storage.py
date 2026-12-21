"""Хранение фото и результатов: папка на диске + JSON на каждое фото. База данных не нужна.

data/images/<id>/
    original.<ext>   — исходный файл как загружен (никогда не меняется)
    image.jpg|png    — рабочая копия, повернутая по EXIF (все координаты — в ней)
    meta.json        — калибровка, обводки, подписи
    cache/           — приведённые к масштабу картинки
"""
from __future__ import annotations

import copy
import json
import os
import re
import shutil
import tempfile
import threading
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np

from . import config
from .errors import AppError, not_found
from .imaging import decode_upload, encode


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def sanitize_filename(name: str, *, default: str = "photo.jpg") -> str:
    """Оставляет только безопасное имя файла без пути и управляющих символов."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    base = re.sub(r"[\x00-\x1f\x7f]+", "", base).strip()
    if not base or base in (".", ".."):
        return default
    return base[:255]


def validate_folder_path(path: str) -> str:
    # Это метаданные библиотеки, а не путь на диске сервера.
    if path and (len(path) > 4096 or any(
        part in ("", ".", "..") or len(part) > 255 or ":" in part or "\\" in part
        or any(ord(c) < 32 for c in part) for part in path.split("/")
    )):
        raise AppError("BAD_FOLDER_PATH", "Некорректный относительный путь папки", 422)
    return path


def folder_ancestors(path: str) -> list[str]:
    parts = path.split("/") if path else []
    return ["/".join(parts[:i]) for i in range(1, len(parts) + 1)]


USER_GROUP_PREFIX = "user:"


def user_group(user_id: str) -> str:
    return f"{USER_GROUP_PREFIX}{user_id}"


def is_in_folder(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "/")


class Store:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.images_dir = self.root / "images"
        self.images_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._meta: dict[str, dict] = {}
        self._cache: OrderedDict[str, np.ndarray] = OrderedDict()
        self._folders_file = self.root / "folders.json"
        self._folders: dict[str, list[str]] = {}
        if self._folders_file.exists():
            try:
                raw = json.loads(self._folders_file.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    self._folders = {k: list(v) for k, v in raw.items() if isinstance(k, str) and isinstance(v, list)}
            except (OSError, ValueError):
                pass
        self._load_all()

    # ------------------------------------------------------------ служебное
    def _load_all(self) -> None:
        for d in sorted(self.images_dir.iterdir()):
            mf = d / "meta.json"
            if mf.is_file():
                try:
                    self._meta[d.name] = json.loads(mf.read_text(encoding="utf-8"))
                except Exception:
                    continue

    def _dir(self, image_id: str) -> Path:
        return self.images_dir / image_id

    def _write_meta(self, meta: dict) -> None:
        d = self._dir(meta["id"])
        tmp = d / "meta.json.tmp"
        tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, d / "meta.json")

    # ------------------------------------------------------------ фото
    def list_folders(self, group: str) -> list[str]:
        with self._lock:
            paths = set(self._folders.get(group, []))
            for meta in self._meta.values():
                if meta.get("group") == group or (config.OFFLINE and meta.get("owner_id") is None):
                    paths.update(folder_ancestors(meta.get("folder_path", "")))
            return sorted(paths)

    def add_folders(self, group: str, paths: list[str]) -> list[str]:
        additions = {parent for path in paths for parent in folder_ancestors(validate_folder_path(path))}
        with self._lock:
            merged = sorted(set(self.list_folders(group)) | additions)
            self._write_folders({**self._folders, group: merged})
            return merged

    def _write_folders(self, folders: dict[str, list[str]]) -> None:
        tmp = self._folders_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(folders, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self._folders_file)
        self._folders = folders

    def delete_folder(self, group: str, path: str) -> list[str]:
        if not path:
            raise AppError("BAD_FOLDER_PATH", "Выберите папку в библиотеке", 422)
        validate_folder_path(path)
        with self._lock:
            paths = self.list_folders(group)
            if path not in paths:
                return []
            remaining = [p for p in paths if not is_in_folder(p, path)]
            images = [m["id"] for m in self.list(group) if is_in_folder(m.get("folder_path", ""), path)]
            staged = Path(tempfile.mkdtemp(prefix=".folder-delete-", dir=self.root))
            moved = []
            try:
                # Убираем каталоги фото из хранилища только вместе с обновлением дерева.
                for image_id in images:
                    src = self._dir(image_id)
                    if src.exists():
                        src.rename(staged / image_id)
                        moved.append(image_id)
                self._write_folders({**self._folders, group: remaining})
            except OSError:
                for image_id in moved:
                    try:
                        (staged / image_id).rename(self._dir(image_id))
                    except OSError:
                        pass
                shutil.rmtree(staged, ignore_errors=True)
                raise
            for image_id in images:
                self._meta.pop(image_id, None)
                self._cache.pop(image_id, None)
        shutil.rmtree(staged, ignore_errors=True)
        return images

    def claim_workspace(self, guest_group: str | None, owner_id: str) -> int:
        """Переносит гостевые снимки и папки браузера в личное пространство вошедшего пользователя."""
        if not guest_group or guest_group.startswith(USER_GROUP_PREFIX):
            return 0
        target = user_group(owner_id)
        claimed = 0
        with self._lock:
            guest_folders = set(self._folders.get(guest_group, []))
            for image_id, meta in list(self._meta.items()):
                if meta.get("owner_id") is None and meta.get("group") == guest_group:
                    updated = copy.deepcopy(meta)
                    updated["owner_id"] = owner_id
                    updated["group"] = target
                    self._write_meta(updated)
                    self._meta[image_id] = updated
                    guest_folders.update(folder_ancestors(updated.get("folder_path", "")))
                    claimed += 1
            if guest_folders or guest_group in self._folders:
                merged = sorted(set(self.list_folders(target)) | guest_folders)
                next_folders = {k: v for k, v in self._folders.items() if k != guest_group}
                if merged:
                    next_folders[target] = merged
                self._write_folders(next_folders)
        return claimed

    def add_image(self, filename: str, data: bytes, group: str | None = None,
                  folder_path: str = "", owner_id: str | None = None) -> tuple[dict, np.ndarray]:
        validate_folder_path(folder_path)
        # При webkitdirectory multipart filename может включать весь относительный путь.
        # Папка хранится отдельно; имя снимка всегда остаётся именем одного файла.
        filename = sanitize_filename(filename)
        if folder_path and not group:
            raise AppError("FOLDER_WITHOUT_GROUP", "Для папки нужна группа библиотеки", 422)
        if len(data) == 0:
            raise AppError("EMPTY_FILE", f"Файл «{filename}» пустой", 422)
        limit = config.upload_limit(filename)
        if len(data) > limit * 1024 * 1024:
            raise AppError("FILE_TOO_LARGE", f"Файл «{filename}» больше {limit:.0f} МБ", 413)
        ext = Path(filename).suffix.lower()
        if ext and ext not in config.ALLOWED_EXTENSIONS:
            raise AppError("BAD_FILE_TYPE", f"Файл «{filename}»: формат {ext} не поддерживается", 415)
        bgr, info = decode_upload(data)
        if ext in (".tif", ".tiff") and info["format"] != "TIFF":
            raise AppError("BAD_TIFF", "Файл с расширением TIFF содержит другой формат", 415)
        h, w = bgr.shape[:2]
        image_id = new_id()
        d = self._dir(image_id)
        try:
            d.mkdir(parents=True)
            (d / f"original{ext or '.bin'}").write_bytes(data)
            lossless = info["format"] in ("PNG", "TIFF", "BMP")
            work_name = "image.png" if lossless else "image.jpg"
            (d / work_name).write_bytes(encode(bgr, "png" if lossless else "jpg", quality=95))
            meta = {
                "id": image_id,
                "filename": filename,
                "original_file": f"original{ext or '.bin'}",
                "work_file": work_name,
                "width": w,
                "height": h,
                "size_bytes": len(data),
                **info,
                "rotated_by_exif": info["rotated_by_exif"],
                "focal35_mm": info.get("focal35_mm"),
                "created_at": now_iso(),
                "owner_id": owner_id,
                "group": group or None,
                "folder_path": folder_path,
                "subject": None,
                "day": None,
                "note": None,
                "detection": None,
                "calibration": None,
                "measurements": [],
            }
            with self._lock:
                if folder_path:
                    self.add_folders(group, [folder_path])
                self._write_meta(meta)
                self._meta[image_id] = meta
                self._remember(image_id, bgr)
                return copy.deepcopy(meta), bgr
        except Exception:
            shutil.rmtree(d, ignore_errors=True)
            raise

    def _remember(self, image_id: str, bgr: np.ndarray) -> None:
        self._cache[image_id] = bgr
        self._cache.move_to_end(image_id)
        while (len(self._cache) > config.CACHE_IMAGES or
               sum(image.nbytes for image in self._cache.values()) > config.CACHE_MB * 1024**2):
            self._cache.popitem(last=False)

    def get(self, image_id: str) -> dict:
        with self._lock:
            m = self._meta.get(image_id)
            if m is None:
                raise not_found("Фото", image_id)
            return copy.deepcopy(m)

    def list(self, group: str | None = None, owner_id: str | None = None, public_only: bool = False) -> list[dict]:
        with self._lock:
            items = []
            for m in self._meta.values():
                if owner_id is not None and m.get("owner_id") != owner_id:
                    continue
                if public_only and m.get("owner_id") is not None:
                    continue
                if group and not (config.OFFLINE and m.get("owner_id") is None) and m.get("group") != group:
                    continue
                items.append(copy.deepcopy(m))
        return sorted(items, key=lambda m: m["created_at"])

    def update(self, image_id: str, **fields) -> dict:
        with self._lock:
            m = self._meta.get(image_id)
            if m is None:
                raise not_found("Фото", image_id)
            updated = copy.deepcopy(m)
            updated.update(fields)
            self._write_meta(updated)
            self._meta[image_id] = updated
            return copy.deepcopy(updated)

    def modify(self, image_id: str, fn):
        """Атомарно изменяет метаданные фото под блокировкой, исключая гонки при параллельных запросах."""
        with self._lock:
            m = self._meta.get(image_id)
            if m is None:
                raise not_found("Фото", image_id)
            updated = copy.deepcopy(m)
            result = fn(updated)
            self._write_meta(updated)
            self._meta[image_id] = updated
            return copy.deepcopy(updated), result

    def save(self, meta: dict) -> None:
        with self._lock:
            image_id = meta["id"]
            if image_id not in self._meta:
                raise not_found("Фото", image_id)
            saved = copy.deepcopy(meta)
            self._write_meta(saved)
            self._meta[image_id] = saved

    def delete(self, image_id: str) -> None:
        with self._lock:
            self.get(image_id)
            shutil.rmtree(self._dir(image_id), ignore_errors=True)
            self._meta.pop(image_id, None)
            self._cache.pop(image_id, None)

    def load_bgr(self, image_id: str) -> np.ndarray:
        with self._lock:
            if image_id in self._cache:
                self._cache.move_to_end(image_id)
                return self._cache[image_id]
            m = self.get(image_id)
        # Декодируем JPEG из тех же байтов, что и при загрузке, в том числе после перезапуска.
        if m["format"] == "JPEG":
            bgr, _ = decode_upload(self.original_path(image_id).read_bytes())
        else:
            bgr = cv2.imread(str(self.work_path(image_id)), cv2.IMREAD_COLOR)
        if bgr is None:
            raise AppError("FILE_MISSING", "Файл фото повреждён или удалён", 500)
        with self._lock:
            self.get(image_id)
            self._remember(image_id, bgr)
        return bgr

    def work_path(self, image_id: str) -> Path:
        return self._dir(image_id) / self.get(image_id)["work_file"]

    def original_path(self, image_id: str) -> Path:
        return self._dir(image_id) / self.get(image_id)["original_file"]

    def cache_dir(self, image_id: str) -> Path:
        p = self._dir(image_id) / "cache"
        p.mkdir(exist_ok=True)
        return p

    def clear_cache(self, image_id: str) -> None:
        shutil.rmtree(self._dir(image_id) / "cache", ignore_errors=True)
