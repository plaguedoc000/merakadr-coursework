"""Локальное выделение объекта. Модель серии обучается по пикселям внутри ROI и вокруг неё."""

import math

import cv2
import numpy as np
from shapely import Polygon, get_parts, make_valid, set_precision

from .contour import autocontour
from .errors import AppError, bad_input
from .geometry import to_points
from .imaging import resize_max
from .scientific import read_tiff


def _features(store, meta):
    if meta["format"] == "TIFF":
        raw, _ = read_tiff(store.original_path(meta["id"]))
        raw, scale = resize_max(raw, 1400)
        if raw.ndim == 2:
            raw = cv2.cvtColor(raw, cv2.COLOR_GRAY2RGB)
        rgb = raw[:, :, :3].astype(np.float32)
        # Не округляем исходный сигнал до 8 бит, в том числе при малом контрасте.
        rgb *= 255 / np.iinfo(raw.dtype).max
    else:
        im, scale = resize_max(store.load_bgr(meta["id"]), 1400)
        rgb = cv2.cvtColor(im, cv2.COLOR_BGR2RGB).astype(np.float32)
    rgb = cv2.medianBlur(rgb, 3)
    r, g, b = cv2.split(rgb)
    features = cv2.merge(((r + g + b) / 5, r - g, b - g))
    return features, scale


def _raster(shape, rings, s):
    mask = np.zeros(shape, np.uint8)
    cv2.fillPoly(mask, [np.rint((np.asarray(p) + 0.5) * s - 0.5).astype(np.int32) for p in rings], 1)
    return mask


def _palette(pixels):
    # Рекурсивное медианное разбиение, без случайной инициализации.
    groups = [pixels[:: max(1, len(pixels) // 12000)]]
    for _ in range(3):
        children = []
        for g in groups:
            std = g.std(axis=0)
            if len(g) < 10 or std.max() < 0.0001:
                children.append(g)
            else:
                children.extend(np.array_split(g[np.argsort(g[:, std.argmax()])], 2))
        groups = children
    return np.array([np.median(g, axis=0) for g in groups], np.float32)


def _distance(data, centers):
    # Число прототипов ограничено числом примеров.
    dist = np.full(data.shape[:2], np.inf, np.float32)
    for center in centers:
        diff = data - center
        np.minimum(dist, np.einsum("ijk,ijk->ij", diff, diff), out=dist)
    return dist


def train(store, examples):
    from .geometry import shape_to_polygon

    model = []
    for meta in examples:
        data, s = _features(store, meta)
        mask = np.zeros(data.shape[:2], np.uint8)
        sizes = []
        for rec in meta["measurements"]:
            outer, _ = shape_to_polygon(rec["shape"], rec.get("points"), rec.get("ellipse"))
            part = _raster(mask.shape, [outer, *rec.get("holes", [])], s)
            sizes.append(part.sum() / part.size)
            mask |= part
        fg = cv2.erode(mask, np.ones((3, 3), np.uint8))
        bg = 1 - cv2.dilate(mask, np.ones((5, 5), np.uint8))
        if not sizes or fg.sum() < 5 or bg.sum() < 5:
            raise bad_input("BAD_EXAMPLE", "На каждом примере нужны контур объекта и видимый фон")
        model.append((_palette(data[fg > 0]), _palette(data[bg > 0]), sizes))
    return model


def _components(mask, scale, min_area):
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        return
    for i, c in enumerate(contours):
        if hierarchy[0, i, 3] != -1 or cv2.contourArea(c) < min_area:
            continue

        def simplify(contour):
            eps = max(0.65, cv2.arcLength(contour, True) * 0.001)
            points = cv2.approxPolyDP(contour, eps, True).reshape(-1, 2)
            return (points + 0.5) / scale - 0.5

        outer = simplify(c)
        if len(outer) < 3:
            continue
        holes = []
        child = hierarchy[0, i, 2]
        while child >= 0:
            ring = simplify(contours[child])
            if len(ring) >= 3 and cv2.contourArea(contours[child]) > max(10, cv2.contourArea(c) * 0.002):
                holes.append(ring)
            child = hierarchy[0, child, 0]
        yield from _polygons(Polygon(outer, holes))


def _polygons(geometry):
    for part in get_parts(make_valid(geometry)):
        if part.geom_type == "Polygon" and part.area >= 4:
            yield part
        elif part.geom_type in ("MultiPolygon", "GeometryCollection"):
            yield from _polygons(part)


def _region(poly):
    def points(ring):
        return np.array(ring.coords[:-1]).round(3).tolist()

    # Контуры соседних пикселей могут касаться в одной вершине. Перед выдачей
    # оставляем строгую вложенность на той же сетке координат, что и хранилище.
    shell = Polygon(poly.exterior)
    inner = []
    for r in poly.interiors:
        hole = Polygon(r)
        if not shell.contains_properly(hole) or any(hole.intersects(p) for p in inner):
            hole = hole.buffer(-0.01, join_style="mitre")
        for piece in get_parts(hole):
            if piece.area >= 1 and shell.contains_properly(piece):
                inner.append(piece)
    return dict(points=points(shell.exterior), holes=[points(r.exterior) for r in inner])


def predict(store, meta, model):
    data, scale = _features(store, meta)
    fg = _distance(data, np.vstack([m[0] for m in model]))
    bg = _distance(data, np.vstack([m[1] for m in model]))
    sizes = [size for m in model for size in m[2]]
    mask = (fg < bg).astype(np.uint8)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    expected = float(np.median(sizes))
    limit = min(50, max(len(m[2]) for m in model))
    ranked = []
    for poly in _components(mask, scale, max(12, min(sizes) * mask.size * 0.08)):
        fraction = poly.area * scale**2 / mask.size
        if fraction > max(sizes) * 8 or fraction > 0.94:
            continue
        fit = min(fraction / expected, expected / fraction)
        ranked.append((fit, poly))
    if not ranked:
        raise bad_input("NO_MATCH", "Похожая область не найдена. Проверьте освещение и примеры.")
    ranked.sort(key=lambda t: -t[0])
    regions = [_region(p) for _, poly in ranked[:limit] for p in _polygons(set_precision(poly, 0.001))]
    if not regions:
        raise bad_input("NO_MATCH", "Уточните контуры обучающих примеров")
    selected = _raster(mask.shape, [regions[0]["points"], *regions[0]["holes"]], scale) > 0
    separation = (bg[selected] - fg[selected]) / (bg[selected] + fg[selected] + 1e-12)
    score = float(np.clip(np.mean(separation), 0, 1)) * math.sqrt(ranked[0][0])
    return regions, round(score, 3)


def _seed_mask(data, x, y, tolerance):
    center = data[y, x]
    dist = np.linalg.norm(data - center, axis=2)
    # Относительный порог сохраняет различия в младших битах 16-битного TIFF.
    cutoff = min(tolerance, max(1e-5, float(np.percentile(dist, 95)) * tolerance / 100))
    mask = (dist <= cutoff).astype(np.uint8)
    cv2.floodFill(mask, None, (int(x), int(y)), 2, flags=4)
    return (mask == 2).astype(np.uint8)


def _auto_holes(data, poly, s):
    mask = _raster(data.shape[:2], [poly.exterior.coords], s)
    outside = cv2.dilate(mask, np.ones((11, 11), np.uint8)) - cv2.dilate(mask, np.ones((5, 5), np.uint8))
    if not outside.any() or mask.sum() < 100:
        return poly
    background = np.median(data[outside > 0], axis=0)
    foreground = np.median(data[mask > 0], axis=0)
    gap = np.linalg.norm(foreground - background)
    if gap < 0.0001:
        return poly
    holes = ((np.linalg.norm(data - background, axis=2) < gap * 0.32) & (mask > 0)).astype(np.uint8)
    inner = cv2.erode(mask, np.ones((5, 5), np.uint8))
    for hole in _components(holes, s, max(12, mask.sum() * 0.002)):
        if not poly.contains_properly(hole):
            continue
        ring = np.rint((np.array(hole.exterior.coords) + 0.5) * s - 0.5).astype(int)
        if inner[ring[:, 1], ring[:, 0]].all():
            poly = poly.difference(hole)
    return poly


def _region_quality(bgr: np.ndarray, poly: Polygon) -> tuple[float, float, float, float, float]:
    """Оценивает качество выделенной области в CIE Lab: (доля кадра, контраст края, неоднородность, 30-й перцентиль градиента, заполненность)."""
    im, s = resize_max(bgr, 800)
    lab = cv2.cvtColor(im, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab[:, :, 0] *= 100.0 / 255.0
    lab[:, :, 1] -= 128.0
    lab[:, :, 2] -= 128.0
    mask = np.zeros(im.shape[:2], np.uint8)
    rings = [poly.exterior, *poly.interiors]
    poly_s = [np.rint((np.asarray(r.coords[:-1]) + 0.5) * s - 0.5).astype(np.int32) for r in rings]
    cv2.fillPoly(mask, poly_s, 1)
    area_frac = float(mask.mean())
    solidity = float(poly.area / max(1e-6, poly.convex_hull.area))
    if mask.sum() < 20:
        return area_frac, 0.0, 999.0, 0.0, solidity
    k3 = np.ones((3, 3), np.uint8)
    k5 = np.ones((5, 5), np.uint8)
    k7 = np.ones((7, 7), np.uint8)
    inner = cv2.erode(mask, k5) > 0
    if inner.sum() < 15:
        inner = mask > 0
    outer = (cv2.dilate(mask, k7) > 0) & (cv2.dilate(mask, k3) == 0)
    in_med = np.median(lab[inner], axis=0)
    out_med = np.median(lab[outer], axis=0) if outer.any() else in_med
    sep = float(np.linalg.norm(in_med - out_med))
    in_mad = float(np.median(np.linalg.norm(lab[inner] - in_med, axis=1)))
    gx = cv2.Sobel(lab, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(lab, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    gmag = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
    ring = (cv2.dilate(mask, k3) > 0) & (cv2.erode(mask, k3) == 0)
    edge_q30 = float(np.percentile(gmag[ring], 30)) if ring.any() else 0.0
    return area_frac, sep, in_mad, edge_q30, solidity


def _prefer_color(c_stats: tuple[float, float, float, float, float], b_stats: tuple[float, float, float, float, float], b_conf: float) -> bool:
    area_c, sep_c, mad_c, eq30_c, sol_c = c_stats
    area_b, _, _, eq30_b, _ = b_stats
    if not (0.001 <= area_c <= 0.45) or sol_c < 0.75:
        return False
    if b_conf >= 0.45 and area_c < 0.40 * area_b:
        return False
    if mad_c <= 3.2 and eq30_c >= 2.2 and sep_c >= 10.0 and sol_c >= 0.80 and (b_conf < 0.65 or eq30_c > eq30_b * 1.35):
        return True
    return False


def _boundary_response(poly: Polygon, res: dict) -> dict:
    regions = [_region(p) for p in _polygons(set_precision(poly, 0.001))]
    if not regions:
        raise bad_input("EMPTY_SELECTION", "Поправка удалит весь объект. Уменьшите допуск.")
    return dict(
        regions=regions,
        warnings=res["warnings"],
        confidence=res["confidence"],
        spread_pct=res["spread_pct"],
        algorithm=res["algorithm"],
    )


def _poly_from_boundary(res: dict) -> Polygon | None:
    poly = Polygon(res["points"])
    if not poly.is_valid:
        poly = max(_polygons(poly), key=lambda p: p.area, default=None)
    return poly


def _box_color_candidate(data, s, box):
    h, w = data.shape[:2]
    corners = to_points(box, min_points=2, max_points=2)
    (left, top), (right, bottom) = np.sort((corners * s).astype(int), axis=0)
    if left < 0 or top < 0 or right > w or bottom > h or min(right - left, bottom - top) < 6:
        raise bad_input("BAD_BOX", "Рамка должна находиться внутри снимка и охватывать объект")
    patch = data[top:bottom, left:right]
    border = np.vstack([patch[0], patch[-1], patch[:, 0], patch[:, -1]])
    dist = _distance(patch, _palette(border))
    scaled = cv2.normalize(dist, None, 0, 255, cv2.NORM_MINMAX, cv2.CV_8U)
    mask = np.zeros((h, w), np.uint8)
    threshold, _ = cv2.threshold(scaled, 0, 1, cv2.THRESH_OTSU)
    roi = (scaled > max(0, threshold * 0.25)).astype(np.uint8)
    mask[top:bottom, left:right] = cv2.morphologyEx(roi, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    return max(_components(mask, s, 9), key=lambda p: p.area, default=None)


def refine(store, meta, point, mode, current, holes, box, tolerance, detect_holes, strategy="auto"):
    if mode != "new" and not current:
        raise bad_input("NO_SELECTION", "Сначала выделите область для уточнения")
    x0, y0 = to_points([point], name="point")[0]
    if not (0 <= x0 < meta["width"] and 0 <= y0 < meta["height"]):
        raise bad_input("POINT_OUTSIDE", "Точка вне снимка")
    if strategy == "boundary":
        from .boundary import find_boundary

        res = find_boundary(store.load_bgr(meta["id"]), point, box=box, tolerance=tolerance)
        poly = _poly_from_boundary(res)
        if not poly:
            raise bad_input("NOTHING_FOUND", "Не удалось построить замкнутый контур. Попробуйте рамку или ручную обводку.")
        if mode != "new":
            from .morphometry import validate_rings

            outer = to_points(current, min_points=3)
            base = Polygon(outer)
            if not base.is_valid:
                raise bad_input("BAD_POINTS", "Проверьте границы области")
            for ring in validate_rings(outer, holes):
                base = base.symmetric_difference(Polygon(ring))
            if mode == "subtract" and not poly.intersects(base):
                raise bad_input("OUTSIDE_ROI", "Щёлкните по лишнему фрагменту внутри выделения")
            poly = base.difference(poly) if mode == "subtract" else base.union(poly)
        return _boundary_response(poly, res)
    data, s = _features(store, meta)
    h, w = data.shape[:2]
    x, y = min(w - 1, int(x0 * s)), min(h - 1, int(y0 * s))
    warnings = []
    candidate = None
    if strategy == "auto" and mode == "new" and meta.get("bit_depth") != 16:
        from .boundary import find_boundary

        bgr = store.load_bgr(meta["id"])
        frame_area = float(meta["width"] * meta["height"])
        if box:
            color_cand = _box_color_candidate(data, s, box)
            b_res = None
            b_poly = None
            try:
                b_res = find_boundary(bgr, point, box=box, tolerance=tolerance)
                b_poly = _poly_from_boundary(b_res)
            except AppError:
                pass
            if b_poly and color_cand:
                c_stats = _region_quality(bgr, color_cand)
                b_stats = _region_quality(bgr, b_poly)
                _, sep_c, mad_c, eq30_c, sol_c = c_stats
                _, _, _, eq30_b, _ = b_stats
                if sol_c >= 0.82 and mad_c <= 3.2 and sep_c >= 12.0 and eq30_c >= 2.5 and eq30_c >= eq30_b * 1.15:
                    candidate = color_cand
                else:
                    return _boundary_response(b_poly, b_res)
            elif b_poly:
                return _boundary_response(b_poly, b_res)
            else:
                candidate = color_cand
        else:
            cal = meta.get("calibration") or {}
            if cal.get("reference") == "grid":
                grid_cand = _grid_object(data, x, y, cal["pitch_px"], tolerance, s)
                if grid_cand is not None and grid_cand.area / frame_area >= 0.0015:
                    candidate = grid_cand
            if candidate is None:
                b_res = None
                b_poly = None
                try:
                    b_res = find_boundary(bgr, point, tolerance=tolerance)
                    b_poly = _poly_from_boundary(b_res)
                except AppError:
                    pass
                c_res = None
                c_poly = None
                try:
                    c_res = autocontour(bgr, point, tolerance)
                    c_cand = Polygon(c_res["points_px"])
                    if not c_cand.is_valid:
                        smoothed = cv2.GaussianBlur(bgr, (0, 0), 1.1)
                        retry = autocontour(smoothed, point, tolerance)
                        c_res = retry
                        c_cand = max(_polygons(Polygon(retry["points_px"])), key=lambda p: p.area, default=None)
                    if c_cand and c_cand.area >= 9:
                        c_poly = c_cand
                except AppError:
                    pass
                if b_poly and c_poly:
                    c_stats = _region_quality(bgr, c_poly)
                    b_stats = _region_quality(bgr, b_poly)
                    if _prefer_color(c_stats, b_stats, float(b_res["confidence"])):
                        candidate = c_poly
                        warnings = c_res["warnings"]
                    else:
                        return _boundary_response(b_poly, b_res)
                elif b_poly:
                    return _boundary_response(b_poly, b_res)
                elif c_poly:
                    candidate = c_poly
                    warnings = c_res["warnings"]
    if candidate is None:
        if box:
            candidate = _box_color_candidate(data, s, box)
        elif mode == "subtract" or meta.get("bit_depth") == 16:
            mask = _seed_mask(data, x, y, tolerance)
            candidate = max(_components(mask, s, 4), key=lambda p: p.area, default=None)
            if candidate and not detect_holes:
                candidate = Polygon(candidate.exterior)
        else:
            cal = meta.get("calibration") or {}
            if cal.get("reference") == "grid":
                candidate = _grid_object(data, x, y, cal["pitch_px"], tolerance, s)
        if candidate is None and not box and mode != "subtract" and meta.get("bit_depth") != 16:
            result = autocontour(store.load_bgr(meta["id"]), point, tolerance)
            warnings = result["warnings"]
            candidate = Polygon(result["points_px"])
            if not candidate.is_valid:
                # При текстурном шуме ищем связную границу повторно после сглаживания.
                smoothed = cv2.GaussianBlur(store.load_bgr(meta["id"]), (0, 0), 1.1)
                retry = autocontour(smoothed, point, tolerance)
                warnings = retry["warnings"]
                candidate = max(_polygons(Polygon(retry["points_px"])), key=lambda p: p.area, default=None)
    if candidate and not detect_holes and mode != "subtract":
        candidate = Polygon(candidate.exterior)
    if candidate and detect_holes and not box and mode != "subtract" and not candidate.interiors:
        candidate = _auto_holes(data, candidate, s)
    if not candidate:
        raise bad_input("NOTHING_FOUND", "Не найдено контрастной области. Измените допуск или рамку.")
    if mode != "new":
        from .morphometry import validate_rings

        outer = to_points(current, min_points=3)
        base = Polygon(outer)
        if not base.is_valid:
            raise bad_input("BAD_POINTS", "Проверьте границы области")
        for ring in validate_rings(outer, holes):
            base = base.symmetric_difference(Polygon(ring))
        if mode == "subtract" and not candidate.intersects(base):
            raise bad_input("OUTSIDE_ROI", "Щёлкните по лишнему фрагменту внутри выделения")
        candidate = base.difference(candidate) if mode == "subtract" else base.union(candidate)
    regions = [_region(p) for p in _polygons(set_precision(candidate, 0.001))]
    if not regions:
        raise bad_input("EMPTY_SELECTION", "Поправка удалит весь объект. Уменьшите допуск.")
    return dict(regions=regions, warnings=warnings)


def _grid_object(data, x, y, pitch, tolerance, scale):
    # Замыкаем тёмные линии толщиной менее одного деления. На ахроматической
    # подложке цвет помогает отличить образец от надписей и теней.
    radius = min(9, max(2, round(0.43 * pitch * scale)))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * radius + 1, 2 * radius + 1))
    brightness = cv2.morphologyEx(data[:, :, 0], cv2.MORPH_CLOSE, kernel)
    seed = data[y, x]
    offset = np.median(data[::6, ::6], axis=(0, 1))
    color = seed[1:] - offset[1:]
    chroma = np.linalg.norm(color)
    delta = offset[0] - seed[0]
    if delta < 12 and chroma < 18:
        return None
    mask = brightness < offset[0] - max(10, delta * max(0.15, 0.55 - tolerance / 180))
    if chroma > 5:
        color_mask = ((data[:, :, 1:] - offset[1:]) @ color) > 0.3 * chroma**2
        mask = (mask & color_mask) | ((data[:, :, 0] < seed[0] + abs(delta) * 0.37) & color_mask)
    mask = cv2.morphologyEx(mask.astype(np.uint8), cv2.MORPH_CLOSE, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    if not mask[y, x]:
        return None
    cv2.floodFill(mask, None, (int(x), int(y)), 2, flags=4)
    part = max(_components((mask == 2).astype(np.uint8), scale, 10), key=lambda p: p.area, default=None)
    return Polygon(part.exterior) if part else None
