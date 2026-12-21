"""Обобщённый поиск замкнутой границы объекта (раны, трансплантаты) в CIE Lab.

Использует полярное динамическое программирование по 144 лучам без обучения под конкретные
фотографии:
- в режиме клика — локально-приоритетный многомасштабный поиск (сначала ближний замкнутый
  контур, чтобы бледные трансплантаты не улетали на тело животного или линейку) с
  автоцентрированием;
- в режиме рамки — масштабно-независимый подбор лучшего замкнутого контура внутри рамки
  (устойчивый к свободным рамкам с большим запасом).
"""
from __future__ import annotations

import math
from typing import Sequence

import cv2
import numpy as np
from shapely import Point, Polygon, get_parts, make_valid

from .errors import bad_input
from .imaging import resize_max

RAYS = 144
MAX_SIDE = 1200


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else (hi if v > hi else v)


def _moving_avg_radial(arr: np.ndarray, rad: int = 2) -> np.ndarray:
    if rad <= 0:
        return arr
    k = 2 * rad + 1
    kernel = np.ones((1, k), dtype=np.float32) / k
    padded = np.pad(arr, ((0, 0), (rad, rad)), mode="edge")
    return cv2.filter2D(padded, -1, kernel, borderType=cv2.BORDER_CONSTANT)[:, rad:-rad]


def _circular_smooth_angular(arr: np.ndarray, weights: Sequence[float]) -> np.ndarray:
    w = np.asarray(weights, dtype=np.float32)
    w = w / w.sum()
    pad = len(w) // 2
    ext = np.concatenate([arr[-pad:], arr, arr[:pad]], axis=0)
    out = np.zeros_like(arr, dtype=np.float32)
    for i, wt in enumerate(w):
        out += wt * ext[i : i + arr.shape[0]]
    return out


def _box_ray_limits(cx: float, cy: float, left: float, top: float, right: float, bottom: float,
                    co: np.ndarray, si: np.ndarray) -> np.ndarray:
    """Расстояние от центра (cx, cy) до границы прямоугольника вдоль каждого луча."""
    limits = np.empty(len(co), dtype=np.float32)
    for j in range(len(co)):
        tx = (right - cx) / co[j] if co[j] > 1e-6 else ((left - cx) / co[j] if co[j] < -1e-6 else np.inf)
        ty = (bottom - cy) / si[j] if si[j] > 1e-6 else ((top - cy) / si[j] if si[j] < -1e-6 else np.inf)
        limits[j] = max(8.0, min(tx, ty))
    return limits


def _polar_edge_map(lab_f: np.ndarray, cx: float, cy: float, r_samples: int, step: float,
                    co: np.ndarray, si: np.ndarray) -> tuple[np.ndarray, float, float]:
    """Строит карту вероятности границы (N, K) в CIE Lab."""
    h, w = lab_f.shape[:2]
    r_idx = np.arange(r_samples, dtype=np.float32)[None, :] * step
    xs = np.clip(np.rint(cx + r_idx * co[:, None]).astype(np.int32), 0, w - 1)
    ys = np.clip(np.rint(cy + r_idx * si[:, None]).astype(np.int32), 0, h - 1)

    L = lab_f[ys, xs, 0]
    A = lab_f[ys, xs, 1]
    B = lab_f[ys, xs, 2]

    L_s = _moving_avg_radial(L, 2)
    A_s = _moving_avg_radial(A, 2)
    B_s = _moving_avg_radial(B, 2)

    # Шаг между внутренней и внешней областью (контрастная рана/объект/язва)
    d = 5
    d_l = 4
    k = r_samples - 10
    sl = slice(d, d + k)
    da = A_s[:, :k] - A_s[:, 2 * d : 2 * d + k]
    db = B_s[:, :k] - B_s[:, 2 * d : 2 * d + k]
    dl = L_s[:, d - d_l : d - d_l + k] - L_s[:, d + d_l : d + d_l + k]

    # Магнитуда цветового/яркостного перепада в перцептивном пространстве Lab (L: 0..100, a/b: -128..127)
    step_mag = np.sqrt(da * da + 0.5 * db * db + 0.25 * dl * dl)

    # Нормализуем перепад по характерному масштабу градиентов в области поиска, чтобы работать
    # и на ярких красных ранах, и на бледных/низкоконтрастных трансплантатах.
    ref_grad = max(6.0, float(np.percentile(step_mag[:, 4:], 85)))
    grad_norm = np.clip(step_mag / ref_grad, 0.0, 1.8)

    # Гребень: тонкий розовый/красный валик (рубец) или тёмная борозда (шов)
    w_ridge = 7
    sl_r = slice(w_ridge, min(r_samples - w_ridge, d + k))
    pink_ridge = np.zeros_like(step_mag)
    dark_valley = np.zeros_like(step_mag)
    if sl_r.stop > sl_r.start:
        off = sl_r.start - d
        end = sl_r.stop - d
        a_mid = A_s[:, sl_r]
        a_sides = 0.5 * (A_s[:, sl_r.start - w_ridge : sl_r.stop - w_ridge] + A_s[:, sl_r.start + w_ridge : sl_r.stop + w_ridge])
        l_mid = L_s[:, sl_r]
        l_sides = 0.5 * (L_s[:, sl_r.start - w_ridge : sl_r.stop - w_ridge] + L_s[:, sl_r.start + w_ridge : sl_r.stop + w_ridge])
        pink_ridge[:, off:end] = np.clip((a_mid - a_sides) / 5.5, 0.0, 1.4)
        dark_valley[:, off:end] = np.clip((l_sides - l_mid) / 14.0, 0.0, 1.4)

    # Определяем, является ли центр заметно более красным (открытая рана) или близким по цвету к фону (заживший трансплантат).
    center_a = float(np.median(A_s[:, 2 : min(10, r_samples)]))
    outer_a = float(np.median(A_s[:, int(r_samples * 0.65) : int(r_samples * 0.9)]))
    color_contrast = center_a - outer_a

    # Для явно окрашенного объекта опираемся преимущественно на направленный переход «изнутри наружу».
    # Для слабоконтрастного объекта подключаем рубцовый/шовный гребень.
    if color_contrast > 10.0:
        out_red = np.clip(da / max(8.0, color_contrast * 0.65), 0.0, 1.7)
        edge = 0.72 * out_red + 0.38 * grad_norm + 0.12 * dark_valley
    else:
        edge = 0.58 * grad_norm + 0.55 * (pink_ridge + dark_valley)

    # Угловое сглаживание (окно 5 лучей), чтобы отсеять точечный шум и одиночные волоски.
    smooth = _circular_smooth_angular(edge, (1, 2, 3, 2, 1))
    full = np.zeros((RAYS, r_samples), dtype=np.float32)
    full[:, sl] = smooth
    return full, center_a, outer_a


def _run_dp(cost: np.ndarray, low: np.ndarray, hi: np.ndarray, target_r: np.ndarray,
            smooth_penalty: float = 0.032, max_jump: int = 8) -> np.ndarray:
    """3-оборотное периодическое динамическое программирование по лучам."""
    n_rays, k_len = cost.shape
    low_i = np.clip(low.astype(np.int32), 4, k_len - 2)
    hi_i = np.clip(hi.astype(np.int32), low_i + 1, k_len - 1)
    dp = np.full(k_len, -1e9, dtype=np.float32)
    dp[low_i[0] : hi_i[0] + 1] = 0.0
    prev = np.zeros((3 * n_rays, k_len), dtype=np.int16)

    r_grid = np.arange(k_len, dtype=np.float32)
    for step_j in range(3 * n_rays):
        j = step_j % n_rays
        lo = int(low_i[j])
        hi_j = int(hi_i[j])
        tgt = max(6.0, float(target_r[j]))
        r_slice = np.arange(lo, hi_j + 1, dtype=np.int32)
        best_val = np.full(len(r_slice), -1e9, dtype=np.float32)
        best_from = r_slice.copy()
        for delta in range(-max_jump, max_jump + 1):
            src = r_slice + delta
            valid = (src >= 0) & (src < k_len)
            if not valid.any():
                continue
            cand = dp[np.clip(src, 0, k_len - 1)] - (smooth_penalty * delta * delta)
            better = valid & (cand > best_val)
            best_val = np.where(better, cand, best_val)
            best_from = np.where(better, src, best_from)
        emission = np.minimum(1.75, cost[j, lo : hi_j + 1]) - 0.55 * ((r_grid[lo : hi_j + 1] / tgt) - 1.0) ** 2
        nxt = np.full(k_len, -1e9, dtype=np.float32)
        nxt[lo : hi_j + 1] = best_val + emission
        prev[step_j, lo : hi_j + 1] = best_from
        dp = nxt

    last_j = (3 * n_rays - 1) % n_rays
    lo_last, hi_last = int(low_i[last_j]), int(hi_i[last_j])
    cur = lo_last + int(np.argmax(dp[lo_last : hi_last + 1]))
    radii = np.zeros(n_rays, dtype=np.float32)
    for step_j in range(3 * n_rays - 1, n_rays - 1, -1):
        if step_j < 2 * n_rays:
            radii[step_j - n_rays] = cur
        cur = int(prev[step_j, cur])
    return radii


def _trace_box(
    lab_f: np.ndarray,
    cx: float,
    cy: float,
    left: float,
    top: float,
    right: float,
    bottom: float,
    co: np.ndarray,
    si: np.ndarray,
    tol_factor: float,
) -> tuple[np.ndarray, float, float, float] | None:
    """Масштабно-независимый поиск лучшего замкнутого контура внутри рамки."""
    h, w = lab_f.shape[:2]
    border_lim = min(cx, cy, w - 1 - cx, h - 1 - cy)
    if border_lim < 12:
        return None
    blim = _box_ray_limits(cx, cy, left, top, right, bottom, co, si)
    max_r = min(border_lim, float(np.max(blim)) * 1.05 + 8.0)
    if max_r < 16:
        return None

    r_samples = 148
    step = max(0.5, max_r / (r_samples - 1))
    cost, _, _ = _polar_edge_map(lab_f, cx, cy, r_samples, step, co, si)
    r_box = blim / step

    best_alpha = 0.72
    best_sc = -1e9
    for alpha in np.linspace(0.35, 0.92, 24):
        r_tgt = np.clip(r_box * alpha, 8.0, r_samples - 8.0)
        vals = np.empty(RAYS, dtype=np.float32)
        for j in range(RAYS):
            lo = max(5, int(r_tgt[j] * 0.78))
            hi = min(r_samples - 6, int(min(r_box[j] * 0.98, r_tgt[j] * 1.22)))
            vals[j] = float(np.max(cost[j, lo : hi + 1])) if hi > lo else 0.0
        sc = 0.60 * float(np.mean(vals)) + 0.40 * float(np.percentile(vals, 25)) - 0.08 * float(alpha)
        if sc > best_sc:
            best_sc = sc
            best_alpha = float(alpha)

    low = np.maximum(6.0, r_box * max(0.18, best_alpha * 0.55))
    hi = np.minimum(r_samples - 7.0, r_box * min(0.98, best_alpha * 1.38))
    target = np.clip(r_box * best_alpha * tol_factor, low, hi)
    radii = _run_dp(cost, low, hi, target, smooth_penalty=0.032, max_jump=8)

    r_int = np.clip(np.rint(radii).astype(np.int32), 0, cost.shape[1] - 1)
    rv = cost[np.arange(RAYS), r_int]
    support = float(np.mean(rv > 0.42))
    strength = float(np.median(rv))
    loop_q = 0.55 * float(np.mean(np.minimum(1.3, rv))) + 0.45 * float(np.percentile(rv, 25))

    smooth_r = _circular_smooth_angular(radii, (1, 2, 3, 2, 1))
    px = np.clip(cx + smooth_r * step * co, 0.0, w - 1.0)
    py = np.clip(cy + smooth_r * step * si, 0.0, h - 1.0)
    pts = np.stack([px, py], axis=1)
    return pts, support, strength, loop_q


def _trace_click_scale(
    lab_f: np.ndarray,
    cx: float,
    cy: float,
    max_r_frac: float,
    co: np.ndarray,
    si: np.ndarray,
    tol_factor: float,
) -> tuple[np.ndarray, float, float, float, float, float] | None:
    """Поиск замкнутого контура вокруг точки клика на заданном максимальном масштабе."""
    h, w = lab_f.shape[:2]
    border_lim = min(cx, cy, w - 1 - cx, h - 1 - cy)
    max_r = min(border_lim, max_r_frac * min(w, h))
    if max_r < 18:
        return None

    r_samples = 148
    step = max(0.55, max_r / (r_samples - 1))
    cost, _, _ = _polar_edge_map(lab_f, cx, cy, r_samples, step, co, si)

    min_idx = max(10, int(0.08 * (r_samples - 10)))
    max_idx = min(r_samples - 12, int(0.88 * (r_samples - 10)))
    best_r = min_idx
    best_score = -1e9
    for r in range(min_idx, max_idx + 1, 2):
        band_lo = max(6, int(round(r * 0.62)))
        band_hi = min(r_samples - 7, int(round(r * 1.38)))
        window = cost[:, band_lo : band_hi + 1]
        d_rel = np.abs(np.arange(band_lo, band_hi + 1, dtype=np.float32) - r) / max(1.0, float(r))
        per_ray = np.max(np.minimum(1.25, window) - 0.65 * d_rel[None, :], axis=1)
        frac = (r - min_idx) / max(1.0, float(max_idx - min_idx))
        score = 0.55 * float(np.mean(per_ray)) + 0.45 * float(np.percentile(per_ray, 25)) - 0.10 * frac
        if score > best_score:
            best_score = score
            best_r = r

    target_val = _clamp(best_r * tol_factor, min_idx, max_idx)
    low = np.full(RAYS, max(6.0, target_val * 0.40), dtype=np.float32)
    hi = np.full(RAYS, min(r_samples - 7.0, target_val * 1.75), dtype=np.float32)
    target = np.full(RAYS, target_val, dtype=np.float32)
    radii = _run_dp(cost, low, hi, target, smooth_penalty=0.032, max_jump=8)

    r_int = np.clip(np.rint(radii).astype(np.int32), 0, cost.shape[1] - 1)
    rv = cost[np.arange(RAYS), r_int]
    support = float(np.mean(rv > 0.42))
    strength = float(np.median(rv))
    loop_q = 0.55 * float(np.mean(np.minimum(1.3, rv))) + 0.45 * float(np.percentile(rv, 25))
    clipped = float(np.mean(radii >= (r_samples - 14)))
    med_frac = float(np.median(radii)) / (r_samples - 1)

    smooth_r = _circular_smooth_angular(radii, (1, 2, 3, 2, 1))
    px = np.clip(cx + smooth_r * step * co, 0.0, w - 1.0)
    py = np.clip(cy + smooth_r * step * si, 0.0, h - 1.0)
    pts = np.stack([px, py], axis=1)
    return pts, support, strength, loop_q, clipped, med_frac


def _to_valid_polygon(pts: np.ndarray, scale: float) -> Polygon | None:
    orig_pts = (pts + 0.5) / scale - 0.5
    poly = Polygon(orig_pts)
    if not poly.is_valid:
        parts = [p for p in get_parts(make_valid(poly)) if p.geom_type == "Polygon" and p.area >= 4]
        if not parts:
            return None
        poly = max(parts, key=lambda p: p.area)
    if poly.area < 16:
        return None
    c = np.asarray(poly.exterior.coords[:-1], dtype=np.float32).reshape(-1, 1, 2)
    eps = max(0.8, cv2.arcLength(c, True) * 0.0022)
    simp = cv2.approxPolyDP(c, eps, True).reshape(-1, 2)
    if len(simp) >= 8:
        cand = Polygon(simp)
        if cand.is_valid and cand.area >= 16:
            poly = cand
    return poly


def find_boundary(
    bgr: np.ndarray,
    point: Sequence[float],
    box: Sequence[Sequence[float]] | None = None,
    tolerance: float = 25.0,
) -> dict:
    """Находит замкнутую границу объекта по клику (или рамке) в CIE Lab."""
    h0, w0 = bgr.shape[:2]
    work_bgr, scale = resize_max(bgr, MAX_SIDE)
    blur = cv2.GaussianBlur(work_bgr, (0, 0), 1.0)
    lab_f = cv2.cvtColor(blur, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab_f[:, :, 0] *= 100.0 / 255.0
    lab_f[:, :, 1] -= 128.0
    lab_f[:, :, 2] -= 128.0

    wh, ww = lab_f.shape[:2]
    angles = (2.0 * math.pi * np.arange(RAYS)) / RAYS
    co = np.cos(angles).astype(np.float32)
    si = np.sin(angles).astype(np.float32)
    tol_factor = _clamp(1.0 + (float(tolerance) - 25.0) / 140.0, 0.75, 1.30)

    box_work = None
    used_frac = 0.30
    if box is not None:
        (x1, y1), (x2, y2) = box[0], box[1]
        left, right = sorted((float(x1) * scale, float(x2) * scale))
        top, bottom = sorted((float(y1) * scale, float(y2) * scale))
        if right - left < 8 or bottom - top < 8:
            raise bad_input("BAD_BOX", "Рамка слишком маленькая — обведите объект целиком")
        cx = 0.5 * (left + right)
        cy = 0.5 * (top + bottom)
        box_work = (left, top, right, bottom)

        first = _trace_box(lab_f, cx, cy, left, top, right, bottom, co, si, tol_factor)
        if first is None:
            raise bad_input("TOO_CLOSE_TO_EDGE", "Рамка слишком близко к краю снимка — отступите от границы")
        pts, support, strength, _ = first
        p1 = Polygon(pts)
        if p1.is_valid and p1.area > 100:
            c1 = p1.centroid
            if left + 8 < c1.x < right - 8 and top + 8 < c1.y < bottom - 8:
                second = _trace_box(lab_f, c1.x, c1.y, left, top, right, bottom, co, si, tol_factor)
                if second is not None:
                    pts, support, strength, _ = second
                    cx, cy = c1.x, c1.y
    else:
        cx = float(point[0]) * scale
        cy = float(point[1]) * scale
        chosen = None
        best_fallback = None
        for frac in (0.18, 0.30, 0.44):
            res = _trace_click_scale(lab_f, cx, cy, frac, co, si, tol_factor)
            if res is None:
                continue
            pts_c, sup_c, str_c, lq_c, clipped_c, med_frac_c = res
            cx_c, cy_c, frac_c = cx, cy, frac

            p1 = Polygon(pts_c)
            if p1.is_valid and p1.area > 80:
                c1 = p1.centroid
                est_r = math.sqrt(p1.area / math.pi)
                shift = math.hypot(c1.x - cx, c1.y - cy)
                if 2.0 < shift < 0.70 * est_r:
                    rec_frac = _clamp((est_r * 2.1) / max(1.0, float(min(wh, ww))), 0.12, 0.46)
                    res2 = _trace_click_scale(lab_f, c1.x, c1.y, rec_frac, co, si, tol_factor)
                    if res2 is not None:
                        p2 = Polygon(res2[0])
                        if p2.is_valid and p2.buffer(4.0).contains(Point(cx, cy)) and res2[3] >= lq_c - 0.05:
                            pts_c, sup_c, str_c, lq_c, clipped_c, med_frac_c = res2
                            cx_c, cy_c, frac_c = c1.x, c1.y, rec_frac

            if best_fallback is None or lq_c > best_fallback[3]:
                best_fallback = (pts_c, sup_c, str_c, lq_c, cx_c, cy_c, frac_c)

            if sup_c >= 0.45 and lq_c >= 0.40 and clipped_c < 0.08 and med_frac_c < 0.76:
                chosen = (pts_c, sup_c, str_c, lq_c, cx_c, cy_c, frac_c)
                break

        if chosen is None:
            chosen = best_fallback
        if chosen is None:
            raise bad_input("TOO_CLOSE_TO_EDGE", "Точка слишком близко к краю снимка — укажите центр объекта")
        pts, support, strength, _, cx, cy, used_frac = chosen

    poly = _to_valid_polygon(pts, scale)
    if poly is None:
        raise bad_input("NOTHING_FOUND", "Не удалось построить замкнутый контур. Попробуйте рамку или ручную обводку.")

    # Проверка устойчивости: 4 прогона со смещением центра на ±12% от эквивалентного радиуса.
    med_area = float(poly.area)
    est_r_work = math.sqrt(max(1.0, med_area * scale * scale) / math.pi)
    offset = max(3.0, est_r_work * 0.12)
    areas = [med_area]
    for dx, dy in ((offset, 0.0), (-offset, 0.0), (0.0, offset), (0.0, -offset)):
        nx, ny = cx + dx, cy + dy
        if 12 <= nx <= ww - 13 and 12 <= ny <= wh - 13:
            if box_work is not None:
                left, top, right, bottom = box_work
                if left + 4 < nx < right - 4 and top + 4 < ny < bottom - 4:
                    res_off = _trace_box(lab_f, nx, ny, left, top, right, bottom, co, si, tol_factor)
                    if res_off is not None:
                        p_off = _to_valid_polygon(res_off[0], scale)
                        if p_off is not None:
                            areas.append(float(p_off.area))
            else:
                res_off = _trace_click_scale(lab_f, nx, ny, used_frac, co, si, tol_factor)
                if res_off is not None:
                    p_off = _to_valid_polygon(res_off[0], scale)
                    if p_off is not None:
                        areas.append(float(p_off.area))

    ref_area = max(1.0, float(np.median(areas)))
    spread_pct = float((max(areas) - min(areas)) / ref_area * 100.0)
    confidence = float(_clamp(support * (1.0 - min(spread_pct, 50.0) / 60.0), 0.0, 1.0))

    warnings = []
    if spread_pct > 15.0 or support < 0.42:
        warnings.append(
            {
                "code": "LOW_CONFIDENCE",
                "message": f"Граница выражена слабо (разброс {spread_pct:.0f}%) — проверьте и при необходимости подтяните край.",
            }
        )
    if box_work is None and est_r_work > 0.18 * min(wh, ww):
        warnings.append(
            {
                "code": "USE_BOX_HINT",
                "message": "Слабый контраст — протяните рамку вокруг объекта для точного контура.",
            }
        )

    coords = np.asarray(poly.exterior.coords[:-1], dtype=np.float64)
    coords[:, 0] = np.clip(coords[:, 0], 0.0, w0 - 1.0)
    coords[:, 1] = np.clip(coords[:, 1], 0.0, h0 - 1.0)
    return {
        "points": coords.round(2).tolist(),
        "holes": [],
        "confidence": round(confidence, 3),
        "support": round(support, 3),
        "strength": round(strength, 3),
        "spread_pct": round(spread_pct, 1),
        "algorithm": "boundary_dp_v1",
        "warnings": warnings,
    }
