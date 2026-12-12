"""Однопроцессная очередь. Выход каждого шага и решение проверяющего живут в meta.json."""

import logging
import secrets
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

import numpy as np

from . import segmentation, service
from .errors import AppError, bad_input
from .references import optics
from .storage import now_iso

_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="series")
_lock = Lock()
_jobs = {}
logger = logging.getLogger(__name__)


def submit(store, targets, examples, preset, owner):
    if not examples and not preset:
        raise bad_input("EMPTY_BATCH", "Выберите примеры или пресет оптики")
    if len(set(targets + examples)) != len(targets + examples):
        raise bad_input("DUPLICATE_IMAGE", "Уберите дубликаты и учебные кадры из списка для обработки")
    if any(not store.get(i)["measurements"] for i in examples):
        raise bad_input("BAD_EXAMPLE", "Сначала обведите объект на каждом примере")
    key = secrets.token_urlsafe(24)
    job = dict(id=key, total=len(targets), done=0, state="queued", errors={}, updated=[], owner=owner)
    with _lock:
        if sum(j["state"] in ("queued", "running", "stopping") for j in _jobs.values()) >= 8:
            raise AppError("BUSY", "Очередь заполнена, повторите позже", 429)
        if len(_jobs) >= 100:
            del _jobs[next(k for k, j in _jobs.items() if j["state"] not in ("running", "queued", "stopping"))]
        _jobs[key] = job
    _pool.submit(_run, store, targets, examples, preset, job)
    return {"id": key}


def status(key, owner, cancel=False):
    with _lock:
        job = _jobs.get(key)
        if not job or job["owner"] != owner:
            raise AppError("NO_JOB", "Пакет не найден или сервер был перезапущен", 404)
        if cancel and job["state"] in ("running", "queued"):
            job["state"] = "stopping"
        return {k: v.copy() if isinstance(v, (list, dict)) else v for k, v in job.items() if k != "owner"}


def _run(store, targets, examples, preset, job):
    with _lock:
        if job["state"] == "stopping":
            job["state"] = "cancelled"
            return
        job["state"] = "running"
    try:
        model = segmentation.train(store, [store.get(i) for i in examples]) if examples else None
        for image_id in targets:
            with _lock:
                if job["state"] == "stopping":
                    break
            try:
                _process(store, image_id, examples, model, preset)
                with _lock:
                    job["updated"].append(image_id)
            except Exception as exc:
                if not isinstance(exc, AppError):
                    logger.exception("Ошибка обработки снимка")
                with _lock:
                    job["errors"][image_id] = exc.message if isinstance(exc, AppError) else "Ошибка анализа"
            finally:
                with _lock:
                    job["done"] += 1
        with _lock:
            job["state"] = "cancelled" if job["state"] == "stopping" else "finished"
    except Exception as exc:
        with _lock:
            job["errors"]["training"] = exc.message if isinstance(exc, AppError) else "Ошибка обучения"
            job["state"] = "failed"


def _process(store, image_id, examples, model, preset):
    meta = store.get(image_id)
    if model and meta["measurements"]:
        raise bad_input("ALREADY_MEASURED", "Пропущено, уже есть измерения")
    cal = meta["calibration"]
    if preset:
        cal = optics(meta, preset.name, preset.px_per_mm, preset.width, preset.height)
        cal["updated_at"] = now_iso()
    records = []
    review = dict(status="pending", examples=examples, updated_at=now_iso())
    if model:
        regions, score = segmentation.predict(store, meta, model)
        review.update(score=score)
        for i, region in enumerate(regions, 1):
            rec = service._make_record(
                "polygon", region["points"], None, f"Область {i}", region["holes"], "series"
            )
            service._statistics(store, meta, rec, np.asarray(rec["points"]))
            service.measurement_view({**meta, "calibration": cal}, rec)
            records.append(rec)

    def commit(current):
        if any(current.get(k) != meta.get(k) for k in ("calibration", "measurements", "review", "owner_id")):
            raise bad_input("CHANGED", "Снимок изменён во время анализа")
        current.update(calibration=cal, review=review)
        current["measurements"].extend(records)

    store.modify(image_id, commit)
    store.clear_cache(image_id)


def review_image(store, image_id, status, reason):
    def commit(m):
        if status == "approved" and (not m["measurements"] or not m.get("calibration")):
            raise bad_input("INCOMPLETE", "Для подтверждения нужны масштаб и контур")
        if status == "rejected" and not reason.strip():
            raise bad_input("NO_REASON", "Укажите причину отклонения")
        m["review"] = {
            **(m.get("review") or {}),
            "status": status,
            "updated_at": now_iso(),
            "reason": reason.strip() if status == "rejected" else "",
        }

    return store.modify(image_id, commit)[0]["review"]
