"""Логика приложения: калибровка, измерения, сравнение, экспорт."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import zipfile
from datetime import datetime, timedelta, timezone

import numpy as np

from shapely import Polygon, get_parts, make_valid

from . import config
from .detection import detect_marker, to_gray
from .errors import AppError, bad_input, not_found
from .geometry import apply_transform, build_calibration, build_segment_calibration, shape_to_polygon
from .grid import find_grid
from .imaging import encode
from .plane import find_sheet
from .references import find_reference
from .morphometry import measure, validate_rings
from .scientific import read_tiff, roi_stats
from .standardize import annotate, draw_caption, draw_outlines, fmt_num, plan_output, warp
from .storage import Store, new_id, now_iso, sanitize_filename

VERSION = "2.1.0"

METHOD_NOTE = (
    "Сетка и печатная рамка задают плоскость, линейка, масштабная плашка и пресет задают постоянный масштаб. "
    "Для площадей вычитаются отверстия с учётом вложенности. "
    "Масштаб также определяется по квадратному эталону известной стороны или по отрезку известной длины "
    "(например, по шкале линейки; по отрезку — только масштаб, без учёта наклона камеры). "
    "По 4 углам эталона строится преобразование «пиксели -> мм на плоскости стола»: аффинное "
    "(масштаб, поворот, лёгкое растяжение) или, при заметном наклоне камеры, перспективное (гомография). "
    "Площадь обводки считается по формуле шнурка (Гаусса) в миллиметрах. "
    "Ограничения: объект и эталон должны лежать в одной плоскости; учебный прототип, не медицинское изделие."
)


# ---------------------------------------------------------------- представления

def _image_urls(image_id: str) -> dict:
    base = f"/api/images/{image_id}"
    return {
        "file": f"{base}/file",
        "preview": f"{base}/preview",
        "original": f"{base}/original",
        "standardized": f"{base}/standardized",
    }


def _dice(poly_a: Polygon, poly_b: Polygon) -> float | None:
    try:
        a = poly_a if poly_a.is_valid else make_valid(poly_a)
        b = poly_b if poly_b.is_valid else make_valid(poly_b)
        denom = float(a.area + b.area)
        if denom <= 0:
            return None
        return float(2.0 * a.intersection(b).area / denom)
    except Exception:
        return None


def measurement_view(meta: dict, rec: dict) -> dict:
    poly, _ = shape_to_polygon(rec["shape"], rec.get("points"), rec.get("ellipse"))
    view = {k: v for k, v in rec.items() if k != "initial_points"}
    cal = meta.get("calibration")
    if cal:
        view.update(measure(cal, poly, rec.get("holes", [])))
        if rec.get("intensity"):
            view["intensity"] = [dict(ch, int_den=ch["mean"] * view["area_mm2"]) for ch in rec["intensity"]]
        view["calibrated"] = True
        init_pts = rec.get("initial_points")
        if init_pts and len(init_pts) >= 3:
            try:
                init_poly = np.asarray(init_pts, dtype=np.float64)
                init_meas = measure(cal, init_poly, [])
                init_area = init_meas.get("area_mm2")
                view["initial_area_mm2"] = round(init_area, 3) if init_area is not None else None
                if init_area and init_area > 0 and view.get("area_mm2") is not None:
                    view["operator_delta_pct"] = round((view["area_mm2"] - init_area) / init_area * 100.0, 2)
                dice = _dice(Polygon(init_poly), Polygon(poly))
                view["operator_dice"] = round(dice, 4) if dice is not None else None
            except Exception:
                view["initial_area_mm2"] = None
                view["operator_delta_pct"] = None
                view["operator_dice"] = None
        elif rec.get("origin") in ("click", "series"):
            view["initial_area_mm2"] = view.get("area_mm2")
            view["operator_delta_pct"] = 0.0
            view["operator_dice"] = 1.0
    else:
        view.update({
            "area_mm2": None, "area_cm2": None, "perimeter_mm": None, "uncertainty_pct": None,
            "calibrated": False,
            "warnings": [{"code": "NOT_CALIBRATED", "message": "Фото не откалибровано: укажите эталон, чтобы получить площадь."}],
        })
    view["_polygon_px"] = poly
    return view


def public(view: dict) -> dict:
    return {k: v for k, v in view.items() if not k.startswith("_")}


def image_status(meta: dict) -> str:
    if meta.get("calibration"):
        return "calibrated"
    det = meta.get("detection")
    if det and det.get("found"):
        return "marker_found"
    if det:
        return "marker_not_found"
    return "uploaded"


def calibration_view(cal: dict | None) -> dict | None:
    if not cal:
        return None
    return dict(cal)


def image_view(meta: dict, with_measurements: bool = True) -> dict:
    v = {
        "id": meta["id"],
        "filename": meta["filename"],
        "width": meta["width"],
        "height": meta["height"],
        "size_bytes": meta["size_bytes"],
        "format": meta["format"],
        "bit_depth": meta.get("bit_depth", 8),
        "has_more_pages": meta.get("has_more_pages", False),
        "review": meta.get("review"),
        "rotated_by_exif": meta["rotated_by_exif"],
        "captured_at": meta.get("captured_at"),
        "subject": meta.get("subject"),
        "day": meta.get("day"),
        "created_at": meta["created_at"],
        "group": meta.get("group"),
        "folder_path": meta.get("folder_path", ""),
        "note": meta.get("note"),
        "status": image_status(meta),
        "urls": _image_urls(meta["id"]),
        "detection": meta.get("detection"),
        "calibration": calibration_view(meta.get("calibration")),
        "measurements_count": len(meta.get("measurements", [])),
    }
    if with_measurements:
        v["measurements"] = [public(measurement_view(meta, r)) for r in meta.get("measurements", [])]
    return v


# ---------------------------------------------------------------- эталон

def run_detection(store: Store, image_id: str, polarity: str = "any", marker_size_mm: float | None = None,
                  auto_calibrate: bool = True, perspective: str = "auto",
                  reference: str = "square", pitch_mm: float | None = None) -> dict:
    meta = store.get(image_id)
    if polarity not in ("dark", "light", "color", "any"):
        raise bad_input("BAD_POLARITY", "polarity: допустимо 'dark', 'light', 'color' или 'any'")
    bgr = store.load_bgr(image_id)
    if reference != "square":
        cal = find_reference(to_gray(bgr), reference, pitch_mm)
        if cal:
            cal["updated_at"] = now_iso()
            det = dict(found=True, reference=cal["reference"], candidates=[], best=None, warnings=[])
            fields = {"calibration": cal, "review": None} if auto_calibrate else {}
            store.clear_cache(image_id)
            return store.update(image_id, detection=det, **fields)
        if reference != "smart":
            raise bad_input("REFERENCE_NOT_FOUND", "Шкала не распознана. Попробуйте указать отрезок вручную.")
    det = detect_marker(bgr, polarity=polarity)
    cal = None
    if reference == "smart" and det["found"] and (det["best"]["confidence"] < .42 or det["best"]["side_px"] < 20):
        det["warnings"].append({"code": "AMBIGUOUS", "message": "Слабый кандидат на квадрат. Укажите эталон вручную."})
        auto_calibrate = False
    if auto_calibrate and det["found"]:
        previous = meta.get("calibration") or {}
        previous_size = None if previous.get("kind") == "segment" or previous.get("reference") else previous.get("marker_size_mm")
        size = marker_size_mm or previous_size or config.DEFAULT_MARKER_MM
        cal = _calibrate(meta, det["best"]["corners_px"], size, perspective, "auto",
                         det["best"]["sigma_px"], candidate_index=0, gray=to_gray(bgr))

    def _apply(m: dict) -> None:
        m["detection"] = det
        if cal is not None:
            m["calibration"] = cal
            m.pop("review", None)

    meta, _ = store.modify(image_id, _apply)
    store.clear_cache(image_id)
    return meta


def _calibrate(meta: dict, corners, size_mm: float, perspective: str, method: str, sigma: float | None,
               candidate_index: int | None = None, gray=None) -> dict:
    # лист бумаги под эталоном целиком в кадре — перспектива по его краям (см. plane.py);
    # листа нет, но есть сетка (коврик для резки, миллиметровка) — по линиям сетки (grid.py)
    plane = find_sheet(gray, corners, size_mm) if gray is not None and perspective != "off" else None
    if gray is not None and perspective != "off" and (plane is None or plane["source"] != "sheet"):
        plane = find_grid(gray, corners, size_mm) or plane
    cal = build_calibration(corners, marker_size_mm=size_mm, perspective=perspective, method=method,
                            sigma_px=sigma, image_size=(meta["width"], meta["height"]), plane=plane,
                            focal35_mm=meta.get("focal35_mm"))
    cal["candidate_index"] = candidate_index
    cal["updated_at"] = now_iso()
    _check_inside(meta, cal["corners_px"], "corners")
    return cal


def _check_inside(meta: dict, pts, name: str) -> None:
    p = np.asarray(pts, dtype=np.float64)
    w, h = meta["width"], meta["height"]
    tol = 0.02 * max(w, h)
    if np.any(p[:, 0] < -tol) or np.any(p[:, 1] < -tol) or np.any(p[:, 0] > w + tol) or np.any(p[:, 1] > h + tol):
        raise bad_input("OUTSIDE_IMAGE",
                        f"{name}: точки за пределами фото {w}×{h}. Координаты должны быть в пикселях исходного фото, а не экрана.")


def _calibrate_segment(meta: dict, segment, length_mm: float | None) -> dict:
    if not length_mm:
        raise bad_input("NO_SEGMENT_LENGTH", "Укажите длину отрезка в мм (segment_mm)")
    cal = build_segment_calibration(segment, length_mm, image_size=(meta["width"], meta["height"]))
    _check_inside(meta, cal["segment_px"], "segment")
    cal["candidate_index"] = None
    cal["updated_at"] = now_iso()
    return cal


def set_calibration(store: Store, image_id: str, corners=None, candidate_index: int | None = None,
                    marker_size_mm: float | None = None, perspective: str | None = None,
                    segment=None, segment_mm: float | None = None) -> dict:
    meta = store.get(image_id)
    old = meta.get("calibration") or {}
    old_segment = old.get("kind") == "segment"
    size = marker_size_mm or (None if old_segment else old.get("marker_size_mm")) or config.DEFAULT_MARKER_MM
    persp = perspective or (None if old_segment else old.get("perspective_mode")) or "auto"
    if segment is not None or (old_segment and corners is None and candidate_index is None):
        # эталон по отрезку: новый, или тот же отрезок с другой длиной
        seg = segment if segment is not None else old["segment_px"]
        cal = _calibrate_segment(meta, seg, segment_mm or (old.get("segment_mm") if old_segment else None))
        meta, _ = store.modify(image_id, lambda m: m.update(calibration=cal, review=None))
        store.clear_cache(image_id)
        return meta
    gray = to_gray(store.load_bgr(image_id))
    if corners is not None:
        cal = _calibrate(meta, corners, size, persp, "manual", None, gray=gray)
    elif candidate_index is not None:
        det = meta.get("detection")
        if not det or not det.get("candidates"):
            raise AppError("NO_DETECTION", "Сначала запустите поиск эталона (/detect)", 409)
        if not (0 <= candidate_index < len(det["candidates"])):
            raise bad_input("BAD_CANDIDATE", f"candidate_index: от 0 до {len(det['candidates']) - 1}")
        c = det["candidates"][candidate_index]
        cal = _calibrate(meta, c["corners_px"], size, persp, "auto", c["sigma_px"], candidate_index, gray=gray)
    elif old:
        cal = _calibrate(meta, old["corners_px"], size, persp, old["method"], old.get("sigma_px"), old.get("candidate_index"),
                         gray=gray)
    else:
        raise bad_input("NO_CORNERS", "Передайте corners (4 угла) или candidate_index")
    meta, _ = store.modify(image_id, lambda m: m.update(calibration=cal, review=None))
    store.clear_cache(image_id)
    return meta


def reset_calibration(store: Store, image_id: str) -> dict:
    meta, _ = store.modify(image_id, lambda m: m.update(calibration=None, review=None))
    store.clear_cache(image_id)
    return meta


# ---------------------------------------------------------------- измерения

def _clean_provenance(provenance: dict | None, fallback_points=None) -> tuple[dict | None, list | None]:
    if not provenance and fallback_points is None:
        return None, None
    prov = None
    init_pts = None
    if isinstance(provenance, dict):
        prov = {
            k: provenance[k]
            for k in ("algorithm", "algorithm_version", "confidence", "spread_pct")
            if provenance.get(k) is not None
        } or None
        raw_pts = provenance.get("initial_points")
        if isinstance(raw_pts, list) and len(raw_pts) >= 3:
            init_pts = [[float(p[0]), float(p[1])] for p in raw_pts[:20000]]
    if init_pts is None and fallback_points is not None:
        init_pts = np.asarray(fallback_points, dtype=np.float64).round(2).tolist()
    return prov, init_pts


def _make_record(shape: str, points, ellipse, label: str | None, holes=None, origin="manual",
                 provenance: dict | None = None) -> dict:
    poly, spec = shape_to_polygon(shape, points, ellipse)
    rec = {"id": new_id(), "label": (label or "").strip() or None, "created_at": now_iso()}
    rec.update(spec, holes=validate_rings(poly, holes), origin=origin)
    rec["manual"] = origin in ("manual", "corrected")
    prov, init_pts = _clean_provenance(provenance, poly if origin in ("click", "series") else None)
    if prov:
        rec["provenance"] = prov
    if init_pts:
        rec["initial_points"] = init_pts
    return rec


def _statistics(store, meta, rec, poly):
    if meta["format"] == "TIFF":
        raw, _ = read_tiff(store.original_path(meta["id"]))
        rec["intensity"] = roi_stats(raw, [poly, *map(np.asarray, rec["holes"])])


def add_measurement(store: Store, image_id: str, shape: str, points=None, ellipse=None,
                    label: str | None = None, save: bool = True, holes=None, origin="manual",
                    provenance: dict | None = None) -> dict:
    rec = _make_record(shape, points, ellipse, label, holes, origin, provenance=provenance)
    poly, _ = shape_to_polygon(rec["shape"], rec.get("points"), rec.get("ellipse"))
    meta = store.get(image_id)
    _check_inside(meta, poly, "points")
    _statistics(store, meta, rec, poly)
    if save:
        def _append(m: dict) -> dict:
            _check_inside(m, poly, "points")
            v = public(measurement_view(m, rec))
            m.setdefault("measurements", []).append(rec)
            m.pop("review", None)
            return v

        _, view = store.modify(image_id, _append)
        store.clear_cache(image_id)
    else:
        meta = store.get(image_id)
        _check_inside(meta, poly, "points")
        view = public(measurement_view(meta, rec))
        view["id"] = None
    view["saved"] = save
    return view


def update_measurement(store: Store, image_id: str, mid: str, **changes) -> dict:
    def _patch(m: dict) -> dict:
        recs = m.get("measurements", [])
        for i, r in enumerate(recs):
            if r["id"] == mid:
                break
        else:
            raise not_found("Измерение", mid)
        r = recs[i]
        if any(changes.get(k) is not None for k in ("shape", "points", "ellipse", "holes")):
            shape = changes.get("shape") or r["shape"]
            new = _make_record(shape, changes.get("points") if changes.get("points") is not None else r.get("points"),
                               changes.get("ellipse") if changes.get("ellipse") is not None else r.get("ellipse"),
                               r.get("label"), changes.get("holes") if changes.get("holes") is not None else r.get("holes"),
                               "corrected")
            new["id"], new["created_at"] = r["id"], r["created_at"]
            if r.get("provenance"):
                new["provenance"] = r["provenance"]
            if r.get("initial_points"):
                new["initial_points"] = r["initial_points"]
            elif r.get("origin") in ("click", "series"):
                old_poly, _ = shape_to_polygon(r["shape"], r.get("points"), r.get("ellipse"))
                new["initial_points"] = np.asarray(old_poly, dtype=np.float64).round(2).tolist()
            poly, _ = shape_to_polygon(new["shape"], new.get("points"), new.get("ellipse"))
            _check_inside(m, poly, "points")
            _statistics(store, m, new, poly)
            m.pop("review", None)
            r = new
        if "label" in changes and changes["label"] is not None:
            r["label"] = changes["label"].strip() or None
        r["updated_at"] = now_iso()
        recs[i] = r
        return public(measurement_view(m, r))

    _, view = store.modify(image_id, _patch)
    store.clear_cache(image_id)
    return view


def delete_measurement(store: Store, image_id: str, mid: str) -> None:
    def _delete(m: dict) -> None:
        before = len(m.get("measurements", []))
        m.pop("review", None)
        m["measurements"] = [r for r in m.get("measurements", []) if r["id"] != mid]
        if len(m["measurements"]) == before:
            raise not_found("Измерение", mid)

    store.modify(image_id, _delete)
    store.clear_cache(image_id)


# ---------------------------------------------------------------- приведение к масштабу

def _require_cal(meta: dict) -> dict:
    cal = meta.get("calibration")
    if not cal:
        raise AppError("NOT_CALIBRATED", f"Фото «{meta['filename']}» не откалибровано: сначала укажите эталон", 409,
                       {"image_id": meta["id"]})
    return cal


def standardized_image(store: Store, image_id: str, px_per_mm: float | None, mode: str = "scale",
                       grid: bool = False, annotate_flag: bool = False, fmt: str = "jpg") -> tuple[bytes, dict]:
    meta = store.get(image_id)
    cal = _require_cal(meta)
    target = float(px_per_mm) if px_per_mm else cal["px_per_mm"]
    key_src = json.dumps([VERSION, round(target, 5), mode, grid, annotate_flag, fmt, cal.get("updated_at"),
                          [(r["id"], r.get("updated_at"), r.get("label")) for r in meta.get("measurements", [])]])
    key = hashlib.md5(key_src.encode()).hexdigest()[:16]
    path = store.cache_dir(image_id) / f"std_{key}.{fmt}"
    M, size, info = plan_output(cal, (meta["width"], meta["height"]), target, mode)
    info = {"px_per_mm": target, "mode": mode, "output_size": list(size), **info}
    if path.is_file():
        return path.read_bytes(), info
    bgr = store.load_bgr(image_id)
    out = warp(bgr, M, size, mode)
    if grid or annotate_flag:
        views = [measurement_view(meta, r) for r in meta.get("measurements", [])] if annotate_flag else []
        out = annotate(out, M, cal, target, views, grid=grid, outlines=annotate_flag)
    data = encode(out, fmt, quality=90)
    path.write_bytes(data)
    return data, info


def _select(store: Store, image_ids: list[str] | None, group: str | None,
            owner_id: str | None = None, public_only: bool = False) -> list[dict]:
    if image_ids is not None:
        return [store.get(i) for i in image_ids]
    if group:
        items = store.list(group, owner_id=owner_id, public_only=public_only)
        if not items:
            raise AppError("EMPTY_GROUP", f"В группе «{group}» нет фото", 404)
        return items
    return store.list(owner_id=owner_id, public_only=public_only)


def _common_target(metas: list[dict], px_per_mm: float | None = None) -> float:
    """Общий масштаб для нескольких фото, пикселей на мм."""
    if px_per_mm:
        return round(float(px_per_mm), 4)
    # по умолчанию — самый «мелкий» масштаб из выбранных: ничего не растягиваем, только уменьшаем
    target = min(m["calibration"]["px_per_mm"] for m in metas)
    # и следим, чтобы результат не был гигантским
    for m in metas:
        k = target / m["calibration"]["px_per_mm"]
        side = max(m["width"], m["height"]) * k
        if side > config.MAX_OUTPUT_SIDE:
            target *= config.MAX_OUTPUT_SIDE / side
    return round(target, 4)


def compare(store: Store, image_ids: list[str] | None = None, group: str | None = None,
            px_per_mm: float | None = None, mode: str = "scale", grid: bool = True,
            annotate_flag: bool = True, owner_id: str | None = None, public_only: bool = False) -> dict:
    metas = _select(store, image_ids, group, owner_id=owner_id, public_only=public_only)
    if len(metas) < 1:
        raise bad_input("NO_IMAGES", "Выберите хотя бы одно фото")
    missing = [m["filename"] for m in metas if not m.get("calibration")]
    if missing:
        raise AppError("NOT_CALIBRATED", "Не откалиброваны: " + ", ".join(missing), 409,
                       {"filenames": missing})
    if mode not in ("scale", "rectify"):
        raise bad_input("BAD_MODE", "mode: допустимо 'scale' или 'rectify'")
    target = _common_target(metas, px_per_mm)
    items = []
    for m in metas:
        cal = m["calibration"]
        M, size, info = plan_output(cal, (m["width"], m["height"]), target, mode)
        marker_out = apply_transform(M, np.array(cal["corners_px"]))
        meas = []
        for r in m.get("measurements", []):
            v = measurement_view(m, r)
            meas.append({
                "id": r["id"], "label": r.get("label"),
                "area_mm2": v["area_mm2"], "area_cm2": v["area_cm2"], "uncertainty_pct": v["uncertainty_pct"],
                "holes_out": [apply_transform(M, np.array(h)).round(2).tolist() for h in r.get("holes", [])],
                "points_out": apply_transform(M, v["_polygon_px"]).round(2).tolist() if r["shape"] == "polygon"
                else apply_transform(M, v["_polygon_px"][::8]).round(2).tolist(),
            })
        q = f"px_per_mm={target}&mode={mode}&grid={'true' if grid else 'false'}&annotate={'true' if annotate_flag else 'false'}"
        items.append({
            "image_id": m["id"],
            "filename": m["filename"],
            "group": m.get("group"),
            "source_px_per_mm": cal["px_per_mm"],
            "scale_factor": info.get("scale_factor"),
            "output_size": list(size),
            "cropped": info.get("cropped", False),
            "url": f"/api/images/{m['id']}/standardized?{q}",
            "marker_corners_out": marker_out.round(2).tolist(),
            "measurements": meas,
        })
    return {
        "px_per_mm": target,
        "one_cm_px": round(10 * target, 3),
        "mode": mode,
        "items": items,
    }


# ---------------------------------------------------------------- экспорт

# Колонки CSV для Excel. Остальные подробности измерения — в report.json архива
CSV_COLUMNS = [
    ("image_filename", "Файл"),
    ("area_mm2", "Площадь, мм²"),
    ("area_cm2", "Площадь, см²"),
    ("perimeter_mm", "Периметр, мм"),
    ("px_per_mm", "Масштаб, пикс/мм"),
    ("measured_at", "Дата"),
    ("folder_path", "Папка"),
]


EXTRA_COLUMNS = [
    ("label", "Область"), ("gross_area_mm2", "Полная площадь, мм²"),
    ("holes_area_mm2", "Отверстия, мм²"), ("holes_pct", "Отверстия, %"), ("holes_count", "Число отверстий"),
    ("feret_max_mm", "Макс. Ферет, мм"), ("feret_min_mm", "Мин. Ферет, мм"), ("feret_angle_deg", "Угол Ферета, °"),
    ("bbox_width_mm", "Габарит X, мм"), ("bbox_height_mm", "Габарит Y, мм"),
    ("ellipse_major_mm", "Большая ось, мм"), ("ellipse_minor_mm", "Малая ось, мм"),
    ("ellipse_angle_deg", "Угол эллипса, °"), ("aspect_ratio", "Отношение осей"),
    ("circularity", "Циркулярность"), ("roundness", "Округлость"), ("solidity", "Солидность"),
    ("calibration", "Эталон"), ("origin", "Способ выделения"),
    ("algorithm", "Алгоритм"), ("confidence", "Уверенность"),
    ("initial_area_mm2", "Авто-площадь, мм²"), ("operator_delta_pct", "Правка оператора, %"),
    ("operator_dice", "Dice авто/оператор"),
    ("review", "Проверка"),
    ("reason", "Причина отклонения"), ("warnings", "Замечания"),
]


def _local_date(iso: str, tz_minutes: int | None) -> str:
    """ISO-время сервера -> «16.10.2026 21:24» в часовом поясе пользователя (смещение от UTC в минутах)."""
    try:
        t = datetime.fromisoformat(iso)
    except (TypeError, ValueError):
        return iso or ""
    if tz_minutes is not None:
        t = t.astimezone(timezone(timedelta(minutes=tz_minutes)))
    return t.strftime("%d.%m.%Y %H:%M")


def export_rows(store: Store, image_ids: list[str] | None = None, group: str | None = None,
                owner_id: str | None = None, public_only: bool = False) -> list[dict]:
    rows = []
    for m in _select(store, image_ids, group, owner_id=owner_id, public_only=public_only):
        cal = m.get("calibration")
        for r in m.get("measurements", []):
            v = measurement_view(m, r)
            warns = (cal or {}).get("warnings", []) + v.get("warnings", [])
            prov = r.get("provenance") or {}
            rows.append({
                **{key: v.get(key) for key, _ in EXTRA_COLUMNS},
                "algorithm": prov.get("algorithm") or "",
                "confidence": prov.get("confidence"),
                "intensity": v.get("intensity", []),
                "review": (m.get("review") or {}).get("status", ""),
                "reason": (m.get("review") or {}).get("reason", ""),
                "image_filename": m["filename"],
                "folder_path": m.get("folder_path", ""),
                "image_id": m["id"],
                "group": m.get("group") or "",
                "measurement_id": r["id"],
                "label": r.get("label") or "",
                "shape": {"polygon": "многоугольник", "circle": "круг", "ellipse": "эллипс"}[r["shape"]],
                "area_mm2": v["area_mm2"],
                "area_cm2": v["area_cm2"],
                "perimeter_mm": v["perimeter_mm"],
                "uncertainty_pct": v["uncertainty_pct"],
                "method": {"scale": "масштаб", "perspective": "перспектива"}.get(v.get("method"), "") if cal else "",
                "px_per_mm": cal["px_per_mm"] if cal else None,
                "marker_size_mm": (cal.get("segment_mm") or cal["marker_size_mm"]) if cal else None,
                "calibration": (cal or {}).get("reference") or ("по отрезку" if cal.get("kind") == "segment"
                                else {"auto": "авто", "manual": "вручную"}.get(cal["method"], "")) if cal else "нет",
                "warnings": "; ".join(w["message"] for w in warns),
                "measured_at": r.get("updated_at") or r["created_at"],
            })
    return rows


def to_csv(rows: list[dict], sep: str = ";", decimal: str = ",", tz_minutes: int | None = None, extended: bool = False) -> bytes:
    buf = io.StringIO()
    wr = csv.writer(buf, delimiter=sep, lineterminator="\r\n")
    columns = CSV_COLUMNS + EXTRA_COLUMNS if extended else CSV_COLUMNS
    stats = (("count", "Пиксели"), ("mean", "Среднее"), ("std", "σ"), ("min", "Мин."),
             ("max", "Макс."), ("median", "Медиана"), ("raw_int_den", "RawIntDen"), ("int_den", "IntDen, ед.·мм²"))
    channels = {c["channel"] for row in rows for c in row.get("intensity", [])} if extended else set()
    additional = [(ch, key, f"{ch} · {label}") for ch in "YRGBA" if ch in channels for key, label in stats]
    wr.writerow([title for _, title in columns] + [title for _, _, title in additional])

    def fmt(v, key):
        if v is None:
            return ""
        if key == "measured_at":
            return _local_date(v, tz_minutes)
        if isinstance(v, float):
            digits = {"area_mm2": 1, "area_cm2": 3, "perimeter_mm": 1, "uncertainty_pct": 1, "px_per_mm": 4, "marker_size_mm": 2}.get(key, 3)
            s = f"{v:.12g}" if extended or 0 < abs(v) < 10**-digits else f"{v:.{digits}f}"
            return s.replace(".", decimal) if decimal != "." else s
        s = str(v)
        # Защита от инъекции формул при открытии CSV в Excel
        if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
            return "'" + s
        return s

    for row in rows:
        by_channel = {c["channel"]: c for c in row.get("intensity", [])}
        wr.writerow([fmt(row[k], k) for k, _ in columns] +
                    [fmt(by_channel.get(ch, {}).get(k), k) for ch, k, _ in additional])
    return ("﻿" + buf.getvalue()).encode("utf-8")


def _safe_zip_stem(filename: str) -> str:
    clean = sanitize_filename(filename)
    stem = clean.rsplit(".", 1)[0].strip(". ")
    return stem or "photo"


def _parse_iso(ts: str) -> datetime:
    t = datetime.fromisoformat(ts)
    return t if t.tzinfo is not None else t.replace(tzinfo=timezone.utc)


def _photo_date(meta: dict) -> str:
    """Дата фото для подписи: последнее изменение области, а без областей — загрузка."""
    times = [r.get("updated_at") or r["created_at"] for r in meta.get("measurements", [])]
    return max(times, key=_parse_iso) if times else meta["created_at"]


def export_files(store: Store, image_ids: list[str] | None = None, group: str | None = None,
                 tz_minutes: int | None = None, owner_id: str | None = None, public_only: bool = False) -> tuple[bytes, str]:
    """«Сохранить файлы»: фото в общем масштабе с контурами эталона и областей и подписью
    «имя файла, площадь, дата» слева внизу, на полосе под фото. Одно фото — JPG, несколько — ZIP.
    Фото без эталона пропускаются."""
    metas = [m for m in _select(store, image_ids, group, owner_id=owner_id, public_only=public_only) if m.get("calibration")]
    if not metas:
        raise AppError("NOT_CALIBRATED", "Нет фото с эталоном — масштаб применить не к чему", 409)
    target = _common_target(metas)
    files: list[tuple[str, bytes]] = []
    used: set[str] = set()
    for m in metas:
        cal = m["calibration"]
        M, size, _ = plan_output(cal, (m["width"], m["height"]), target, "scale")
        out = warp(store.load_bgr(m["id"]), M, size, "scale")
        views = [measurement_view(m, r) for r in m.get("measurements", [])]
        areas = [v["area_mm2"] for v in views if v["area_mm2"] is not None]
        out = draw_outlines(out, M, cal, views)
        out = draw_caption(out, [
            m["filename"],
            f"Площадь: {fmt_num(sum(areas), 1)} мм²" if areas else "Площадь: —",
            _local_date(_photo_date(m), tz_minutes),
        ], target)
        stem = _safe_zip_stem(m["filename"])
        name, n = f"{stem}.jpg", 2
        while name in used:
            name, n = f"{stem}_{n}.jpg", n + 1
        used.add(name)
        files.append((name, encode(out, "jpg", quality=92)))
    if len(files) == 1:
        return files[0][1], "image/jpeg"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files:
            z.writestr(name, data)
    return buf.getvalue(), "application/zip"


def export_zip(store: Store, image_ids: list[str] | None = None, group: str | None = None,
               px_per_mm: float | None = None, mode: str = "scale",
               owner_id: str | None = None, public_only: bool = False) -> bytes:
    metas = _select(store, image_ids, group, owner_id=owner_id, public_only=public_only)
    rows = export_rows(store, [m["id"] for m in metas])
    calibrated = [m for m in metas if m.get("calibration")]
    report = {
        "generated_at": now_iso(),
        "software": f"MeraKadr backend {VERSION}",
        "method": METHOD_NOTE,
        "images": [image_view(m) for m in metas],
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("measurements.csv", to_csv(rows, extended=True))
        z.writestr("report.json", json.dumps(report, ensure_ascii=False, indent=1))
        if calibrated:
            cmp = compare(store, [m["id"] for m in calibrated], px_per_mm=px_per_mm, mode=mode)
            used = set()
            for it in cmp["items"]:
                data, _ = standardized_image(store, it["image_id"], cmp["px_per_mm"], mode, grid=True, annotate_flag=True)
                stem = _safe_zip_stem(it["filename"])
                name = f"standardized/{stem}_std.jpg"
                n = 2
                while name in used:
                    name = f"standardized/{stem}_std_{n}.jpg"
                    n += 1
                used.add(name)
                z.writestr(name, data)
        z.writestr("README.txt",
                   "Отчёт МераКадр\r\n\r\n"
                   "measurements.csv — таблица измерений (открывается в Excel)\r\n"
                   "report.json — полные параметры калибровки и измерений\r\n"
                   "standardized/ — фото, приведённые к общему масштабу, с сеткой 1 см\r\n\r\n"
                   + METHOD_NOTE + "\r\n")
    return buf.getvalue()
