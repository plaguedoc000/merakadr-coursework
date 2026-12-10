"""«Волшебная палочка» (бета): клик внутри объекта -> программа предлагает обводку.

Алгоритм работает в два этапа:
1. На уменьшенной копии (до 800 пикс.) адаптивно подбираем порог цветовой близости в перцептивном
   пространстве LAB так, чтобы замкнутая граница области максимально совпадала с реальным перепадом
   цвета на фото (это предотвращает «протекание» на фон при низком контрасте и одновременно
   захватывает неоднородные или затенённые участки объекта).
2. В локальном окне исходного разрешения переходим в линейный свет RGB, оцениваем локальный цвет
   объекта и фона по обе стороны границы (с отсевом чужеродных цветов вроде линий сетки) и
   извлекаем субпиксельный контур уровня α = 0,5 методом Marching Squares.

Если передать union — уже выделенные области, — новая область аккуратно объединяется с касающимися
и сохраняет отдельные куски без искажения. Пользователь всегда может поправить точки вручную.
"""
from __future__ import annotations

import math

import cv2
import numpy as np

from .detection import LINEAR
from .errors import bad_input
from .geometry import is_self_intersecting, polygon_area
from .imaging import resize_max

COARSE_SIDE = 800  # сторона уменьшенной копии для первичного поиска объекта
FINE_SIDE = 2400  # окно точного выделения: не больше 2400 пикс. по стороне

# Таблица переходов Marching Squares (обход против часовой стрелки вокруг маски = 1).
# Рёбра ячейки 2×2: 0 = верх, 1 = право, 2 = низ, 3 = лево.
_MS_LUT: dict[int, tuple[tuple[int, int], ...]] = {
    1: ((3, 2),),
    2: ((2, 1),),
    3: ((3, 1),),
    4: ((1, 0),),
    6: ((2, 0),),
    7: ((3, 0),),
    8: ((0, 3),),
    9: ((0, 2),),
    11: ((0, 1),),
    12: ((1, 3),),
    13: ((1, 2),),
    14: ((2, 3),),
}


def _simplify_poly(poly: np.ndarray, max_points: int) -> np.ndarray:
    """Упрощает субпиксельный контур, сохраняя острые углы и избегая самопересечений."""
    c = poly.astype(np.float32).reshape(-1, 1, 2)
    peri = cv2.arcLength(c, True)
    eps = min(0.45, 0.0008 * peri)
    approx = cv2.approxPolyDP(c, eps, True)
    while len(approx) > max_points:
        eps *= 1.35
        approx = cv2.approxPolyDP(c, eps, True)
    out = approx.reshape(-1, 2).astype(np.float64)
    if len(out) >= 3 and not is_self_intersecting(out):
        return out
    for mult in (1.5, 2.5, 4.0, 8.0):
        cand = cv2.approxPolyDP(c, max(eps * mult, 0.5), True).reshape(-1, 2).astype(np.float64)
        if len(cand) >= 3 and not is_self_intersecting(cand):
            return cand
    return out


def _marching_squares_outer(field: np.ndarray, mask: np.ndarray, level: float = 0.5) -> np.ndarray | None:
    """Извлекает точный субпиксельный внешний контур уровня field == level по границе бинарной маски."""
    h, w = mask.shape
    m = np.zeros((h + 2, w + 2), np.uint8)
    m[1:-1, 1:-1] = (mask > 0).astype(np.uint8)
    f = np.pad(field.astype(np.float32), 1, mode="edge")
    # На искусственной внешней рамке держим значение строго ниже уровня, чтобы контур оставался в кадре
    below = level - 0.5
    f[0, :] = np.minimum(f[0, :], below)
    f[-1, :] = np.minimum(f[-1, :], below)
    f[:, 0] = np.minimum(f[:, 0], below)
    f[:, -1] = np.minimum(f[:, -1], below)

    code = (m[:-1, :-1] << 3) | (m[:-1, 1:] << 2) | (m[1:, 1:] << 1) | m[1:, :-1]
    active_r, active_c = np.nonzero((code != 0) & (code != 15))
    if len(active_r) == 0:
        return None

    # Упаковываем идентификатор ребра (ориентация, строка, столбец) в одно целое число
    stride = w + 3
    off_v = (h + 3) * stride

    def ekey(r: int, c: int, e: int) -> int:
        if e == 0:
            return r * stride + c
        if e == 1:
            return off_v + r * stride + (c + 1)
        if e == 2:
            return (r + 1) * stride + c
        return off_v + r * stride + c

    nxt: dict[int, int] = {}
    lut = _MS_LUT
    codes_act = code[active_r, active_c].tolist()
    for r, c, k in zip(active_r.tolist(), active_c.tolist(), codes_act):
        if k == 5:
            center = 0.25 * (float(f[r, c]) + float(f[r, c + 1]) + float(f[r + 1, c + 1]) + float(f[r + 1, c]))
            pairs = ((3, 0), (1, 2)) if center >= level else ((3, 2), (1, 0))
        elif k == 10:
            center = 0.25 * (float(f[r, c]) + float(f[r, c + 1]) + float(f[r + 1, c + 1]) + float(f[r + 1, c]))
            pairs = ((0, 1), (2, 3)) if center >= level else ((0, 3), (2, 1))
        else:
            pairs = lut[k]
        for e0, e1 in pairs:
            nxt[ekey(r, c, e0)] = ekey(r, c, e1)

    visited: set[int] = set()
    best_loop = None
    for start in nxt:
        if start in visited:
            continue
        loop = []
        cur = start
        while cur not in visited:
            visited.add(cur)
            loop.append(cur)
            cur = nxt.get(cur)
            if cur is None:
                break
        if cur == start and len(loop) >= 3:
            if best_loop is None or len(loop) > len(best_loop):
                best_loop = loop
    if not best_loop:
        return None

    keys = np.array(best_loop, dtype=np.int64)
    is_v = keys >= off_v
    rem = np.where(is_v, keys - off_v, keys)
    rs = (rem // stride).astype(np.int32)
    cs = (rem % stride).astype(np.int32)

    v0 = f[rs, cs]
    v1 = np.where(is_v, f[rs + 1, cs], f[rs, cs + 1])
    denom = v1 - v0
    safe = np.abs(denom) > 1e-6
    t = np.where(safe, (level - v0) / np.where(safe, denom, 1.0), 0.5)
    t = np.clip(t, 0.0, 1.0)
    xs = (cs - 1).astype(np.float64) + np.where(is_v, 0.0, t)
    ys = (rs - 1).astype(np.float64) + np.where(is_v, t, 0.0)
    return np.column_stack([xs, ys])


def _lab_features(bgr: np.ndarray) -> np.ndarray:
    """Координаты LAB, приведённые к перцептивной метрике (в OpenCV L растянуто в 2,55 раза относительно a и b)."""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab[:, :, 0] *= 0.5
    return lab


def _fill_holes(mask: np.ndarray) -> np.ndarray:
    """Заливает внутренние дыры (блики, шум, тонкие линии внутри объекта), не трогая внешние вогнутости."""
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return mask
    out = np.zeros_like(mask)
    cv2.drawContours(out, cnts, -1, 255, cv2.FILLED)
    return out


def _seed_component_bbox(binary: np.ndarray, sx: int, sy: int) -> tuple[np.ndarray, tuple[int, int, int, int]] | None:
    """Связная компонента точки клика (с залитыми внутренними дырами) в плотном окне вокруг неё."""
    h, w = binary.shape
    if not binary[sy, sx]:
        return None
    ff_mask = np.zeros((h + 2, w + 2), np.uint8)
    work = binary.copy()
    _, _, _, rect = cv2.floodFill(work, ff_mask, (sx, sy), 128, 0, 0, 4 | cv2.FLOODFILL_MASK_ONLY | (255 << 8))
    rx, ry, rw, rh = rect
    if rw <= 0 or rh <= 0:
        return None
    pad = 10
    x0, y0 = max(0, rx - pad), max(0, ry - pad)
    x1, y1 = min(w, rx + rw + pad), min(h, ry + rh + pad)
    sub = ff_mask[y0 + 1:y1 + 1, x0 + 1:x1 + 1].copy()
    sub = _fill_holes(sub)
    return sub, (x0, y0, x1, y1)


def _subsample_median(arr: np.ndarray, max_n: int = 1500) -> np.ndarray:
    n = len(arr)
    if n > max_n:
        arr = arr[:: max(1, n // max_n)]
    return np.median(arr, axis=0)


def _discover_region(small: np.ndarray, sx: int, sy: int, tol: float) -> tuple[np.ndarray | None, float]:
    """Адаптивный поиск объекта вокруг точки клика на уменьшенной копии.

    Перебираем пороги цветовой близости и выбираем контур с наиболее выраженной замкнутой границей
    (по 30-му процентилю градиента вдоль периметра и отношению контраста к внутреннему шуму).
    Если выраженного объекта нет (клик по пустому фону), возвращаем обычную заливку по tolerance.
    """
    h, w = small.shape[:2]
    # Билатеральный фильтр подавляет шум камеры, но оставляет резкие углы и тонкие детали нетронутыми
    smooth = cv2.bilateralFilter(small, d=5, sigmaColor=12, sigmaSpace=2.5)
    feat = _lab_features(smooth)

    # Опорный цвет берём как медиану окна 3×3 вокруг клика, чтобы случайный шумный пиксель не сбил заливку
    y0, y1 = max(0, sy - 1), min(h, sy + 2)
    x0, x1 = max(0, sx - 1), min(w, sx + 2)
    c0 = np.median(feat[y0:y1, x0:x1].reshape(-1, 3), axis=0)
    dist = np.linalg.norm(feat - c0[None, None, :], axis=2).astype(np.float32)
    dist[sy, sx] = 0.0

    gx = cv2.Sobel(feat, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(feat, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    grad = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))

    r_loc = 8
    ly0, ly1 = max(0, sy - r_loc), min(h, sy + r_loc + 1)
    lx0, lx1 = max(0, sx - r_loc), min(w, sx + r_loc + 1)
    local_grad_floor = float(np.percentile(grad[ly0:ly1, lx0:lx1], 25))

    tau_max = float(np.clip(tol * 1.5, 4.0, 120.0))
    tau_default = float(np.clip(tol * 0.75, 2.0, 90.0))
    taus = np.unique(np.concatenate([np.geomspace(2.2, tau_max, 16), [tau_default]]))

    k3 = np.ones((3, 3), np.uint8)
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    k9 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))

    candidates = []
    prev_area = 0
    for tau in taus:
        binary = (dist <= tau).astype(np.uint8) * 255
        found = _seed_component_bbox(binary, sx, sy)
        if found is None:
            continue
        sub, (bx0, by0, bx1, by1) = found
        area = int(cv2.countNonZero(sub))
        frac = area / (h * w)
        if area < 12:
            continue
        if frac > 0.48:
            break  # заливка утекла в фон — более широкие пороги уже не проверяем
        if prev_area > 0 and abs(area - prev_area) / max(prev_area, 1) < 0.01 and candidates:
            prev_area = area
            continue
        prev_area = area

        er = cv2.erode(sub, k3, iterations=1)
        dil1 = cv2.dilate(sub, k3, iterations=1)
        b_wide = (dil1 > 0) & (er == 0)
        if int(b_wide.sum()) < 8:
            continue

        grad_roi = grad[by0:by1, bx0:bx1]
        feat_roi = feat[by0:by1, bx0:bx1]
        g_vals = grad_roi[b_wide]
        g_med = float(np.median(g_vals))
        g_p30 = float(np.percentile(g_vals, 30))

        core = cv2.erode(sub, k5, iterations=1) > 0
        if int(core.sum()) < 10:
            core = sub > 0
        outer = (cv2.dilate(sub, k9, iterations=1) > 0) & (dil1 == 0)
        if int(outer.sum()) < 10:
            continue

        f_in = feat_roi[core]
        f_out = feat_roi[outer]
        c_in = _subsample_median(f_in)
        c_out = _subsample_median(f_out)
        sep = float(np.linalg.norm(c_in - c_out))

        step = max(1, len(f_in) // 1000)
        in_mad = float(np.median(np.linalg.norm(f_in[::step] - c_in[None, :], axis=1))) * 1.4826
        g_in_vals = grad_roi[core]
        in_grad = float(np.median(g_in_vals[::step])) if len(g_in_vals) >= 10 else local_grad_floor
        noise_ref = max(in_mad, in_grad, local_grad_floor, 0.5)
        snr = sep / noise_ref

        borders_touched = (
            int(by0 == 0 and sub[0].any())
            + int(by1 == h and sub[-1].any())
            + int(bx0 == 0 and sub[:, 0].any())
            + int(bx1 == w and sub[:, -1].any())
        )
        border_pen = 0.25 if (borders_touched >= 3 and frac > 0.15) else (0.6 if (borders_touched >= 2 and frac > 0.25) else 1.0)

        edge_strength = math.sqrt(max(g_med, 0.0) * max(g_p30, 0.0))
        edge_ratio = g_p30 / max(in_grad, local_grad_floor, 0.4)

        # Отсекаем случайные шумовые пятна на ровном фоне
        if not (snr >= 3.2 and sep >= 4.0 and edge_ratio >= 1.6 and g_p30 >= 0.85):
            continue

        score = edge_strength * math.log1p(snr) * (1.0 + 0.08 * math.log1p(area)) * border_pen
        candidates.append((score, float(snr), sub, (bx0, by0, bx1, by1)))

    if not candidates:
        binary = (dist <= tau_default).astype(np.uint8) * 255
        found = _seed_component_bbox(binary, sx, sy)
        if found is None:
            return None, 0.0
        sub, (bx0, by0, bx1, by1) = found
        full = np.zeros((h, w), np.uint8)
        full[by0:by1, bx0:bx1] = sub
        return full, 0.0

    _, snr_b, sub_b, (bx0, by0, bx1, by1) = max(candidates, key=lambda x: x[0])
    full = np.zeros((h, w), np.uint8)
    full[by0:by1, bx0:bx1] = sub_b
    return full, snr_b


def _local_extrapolate(lin: np.ndarray, mask_bool: np.ndarray, sigma: float) -> np.ndarray:
    """Нормированная гауссова экстраполяция 3-канального поля цвета с mask_bool на всё окно."""
    ch, cw = mask_bool.shape
    fallback = _subsample_median(lin[mask_bool])
    if sigma >= 8.0 and min(ch, cw) >= 80:
        ds = 0.25
        sw, sh = max(8, int(round(cw * ds))), max(8, int(round(ch * ds)))
        w_f = mask_bool.astype(np.float32)
        w_s = cv2.resize(w_f, (sw, sh), interpolation=cv2.INTER_AREA)
        lw_s = cv2.resize(lin * w_f[:, :, None], (sw, sh), interpolation=cv2.INTER_AREA)
        sig_s = sigma * ds
        ws = cv2.GaussianBlur(w_s, (0, 0), sig_s)
        lws = cv2.GaussianBlur(lw_s, (0, 0), sig_s)
        valid = ws > 1e-6
        out_s = np.where(valid[:, :, None], lws / np.maximum(ws[:, :, None], 1e-6), fallback[None, None, :])
        return cv2.resize(out_s.astype(np.float32), (cw, ch), interpolation=cv2.INTER_LINEAR)

    w = mask_bool.astype(np.float32)
    ws = cv2.GaussianBlur(w, (0, 0), sigma)
    lw = cv2.GaussianBlur(lin * w[:, :, None], (0, 0), sigma)
    valid = ws > 1e-6
    return np.where(valid[:, :, None], lw / np.maximum(ws[:, :, None], 1e-6), fallback[None, None, :]).astype(np.float32)


def _refine_crop_subpixel(crop: np.ndarray, init_mask_crop: np.ndarray, fx: int, fy: int, snr: float) -> tuple[np.ndarray | None, np.ndarray | None]:
    """Уточняет маску в окне полного разрешения и извлекает субпиксельный контур α = 0,5 в линейном RGB."""
    ch, cw = crop.shape[:2]
    m0 = (init_mask_crop > 0).astype(np.uint8) * 255
    if cv2.countNonZero(m0) < 12:
        return None, None

    dist_in = cv2.distanceTransform(m0, cv2.DIST_L2, 3)
    dist_out = cv2.distanceTransform(255 - m0, cv2.DIST_L2, 3)
    max_r = float(dist_in.max())

    # Оптическое смешивание (антиалиасинг, расфокус, смаз) линейно именно в линейном RGB
    lin = LINEAR[crop]

    core_thr = max(1.5, min(6.0, 0.35 * max_r))
    core = dist_in >= core_thr
    if int(core.sum()) < 16:
        core = m0 > 0

    far_in = max(10.0, min(22.0, 0.25 * max_r + 8.0))
    far_out = far_in + max(12.0, min(30.0, 0.35 * max_r + 10.0))
    bg_ring = (dist_out >= far_in) & (dist_out <= far_out)
    if int(bg_ring.sum()) < 24:
        bg_ring = (dist_out >= 3.0) & (dist_out <= max(12.0, far_out))
    if int(bg_ring.sum()) < 16:
        return None, None

    fg_med = _subsample_median(lin[core])
    bg_med = _subsample_median(lin[bg_ring])
    d_glob = fg_med - bg_med
    d_glob_norm2 = float(np.dot(d_glob, d_glob))
    d_glob_norm = math.sqrt(d_glob_norm2)
    if d_glob_norm < 3.0:
        return None, None

    # Отсеиваем из кольца фона посторонние предметы (соседний эталон, линии сетки, другой образец)
    bg_vals = lin[bg_ring]
    bg_dist = np.linalg.norm(bg_vals - bg_med[None, :], axis=1)
    bg_mad = float(np.median(bg_dist[:: max(1, len(bg_dist) // 1000)])) * 1.4826 + 2.0
    alpha_bg = ((bg_vals - bg_med[None, :]) @ d_glob) / d_glob_norm2
    ys_b, xs_b = np.nonzero(bg_ring)
    keep_bg = (bg_dist <= max(3.0 * bg_mad, 15.0)) & (alpha_bg < 0.30)
    clean_bg_ring = bg_ring
    if int(keep_bg.sum()) >= 20:
        clean_bg_ring = np.zeros_like(bg_ring)
        clean_bg_ring[ys_b[keep_bg], xs_b[keep_bg]] = True

    # Оцениваем ширину размытия края: учитываем только пиксели на отрезке [фон, объект] в 3D RGB
    delta_g = lin - bg_med[None, None, :]
    alpha_glob = np.sum(delta_g * d_glob[None, None, :], axis=2) / d_glob_norm2
    a_clamped = np.clip(alpha_glob, 0.0, 1.0)
    perp_g = np.linalg.norm(delta_g - a_clamped[:, :, None] * d_glob[None, None, :], axis=2) / d_glob_norm
    mix_alpha_g = np.where(perp_g < 0.30, alpha_glob, 0.0)

    far_shell = (dist_out >= 22) & (dist_out < 28)
    far_base = float(np.percentile(mix_alpha_g[far_shell], 88)) if int(far_shell.sum()) >= 20 else 0.0
    blur_reach = 3.0
    for r_step in range(3, 21, 2):
        shell = (dist_out >= r_step) & (dist_out < r_step + 2)
        if int(shell.sum()) < 15:
            break
        if float(np.percentile(mix_alpha_g[shell], 88)) > max(0.25, far_base + 0.15):
            blur_reach = float(r_step + 3)
        else:
            break

    # При сильном размытии сдвигаем опорное кольцо фона за пределы шлейфа размытия
    if blur_reach > far_in - 2:
        far_in2 = blur_reach + 3.0
        far_out2 = far_in2 + 16.0
        bg_ring2 = (dist_out >= far_in2) & (dist_out <= far_out2)
        if int(bg_ring2.sum()) >= 24:
            bg_med2 = _subsample_median(lin[bg_ring2])
            ys_b, xs_b = np.nonzero(bg_ring2)
            bg_vals2 = lin[bg_ring2]
            bg_dist2 = np.linalg.norm(bg_vals2 - bg_med2[None, :], axis=1)
            bg_mad2 = float(np.median(bg_dist2[:: max(1, len(bg_dist2) // 1000)])) * 1.4826 + 2.0
            keep2 = bg_dist2 <= max(3.0 * bg_mad2, 15.0)
            if int(keep2.sum()) >= 20:
                clean_bg_ring = np.zeros_like(bg_ring2)
                clean_bg_ring[ys_b[keep2], xs_b[keep2]] = True

    core_r = max(1.5, min(max_r * 0.45, max(3.0, blur_reach * 0.5)))
    clean_core = dist_in >= core_r
    if int(clean_core.sum()) < 16:
        clean_core = core

    # Локальные поля цвета объекта и фона компенсируют градиенты освещения по кадру
    sigma_field = float(np.clip(max(12.0, 0.25 * max_r, blur_reach * 1.5), 12.0, 48.0))
    c_fg = _local_extrapolate(lin, clean_core, sigma_field)
    c_bg = _local_extrapolate(lin, clean_bg_ring, sigma_field)

    diff = c_fg - c_bg
    denom = np.sum(diff * diff, axis=2)
    weak = denom < max(4.0 ** 2, 0.15 * d_glob_norm2)
    if weak.any():
        diff[weak] = d_glob
        c_bg[weak] = bg_med
        denom[weak] = d_glob_norm2

    delta = lin - c_bg
    alpha = np.sum(delta * diff, axis=2) / denom
    # 3D-фильтр согласованности цвета на внешней кромке: подавляет чужеродные цвета (линии сетки),
    # не искажая настоящее оптическое смешивание объекта и фона
    a_clip = np.clip(alpha, 0.0, 1.0)
    r_perp = np.linalg.norm(delta - a_clip[:, :, None] * diff, axis=2)
    perp_rel = r_perp / np.sqrt(denom)
    excess = np.maximum(0.0, perp_rel - 0.30)
    gate = np.exp(-((excess / 0.22) ** 2))
    alpha_gated = np.where(dist_in <= 1.5, alpha * gate, alpha)
    alpha_gated = np.clip(alpha_gated, -0.5, 1.5).astype(np.float32)

    if snr < 18.0:
        sig_a = float(np.clip((18.0 - snr) / 14.0, 0.35, 1.0))
        alpha_s = cv2.GaussianBlur(alpha_gated, (0, 0), sig_a)
    else:
        alpha_s = cv2.GaussianBlur(alpha_gated, (0, 0), 0.45)

    r_expand = max(3.5, blur_reach + 3.0)
    r_shrink = max(4.0, min(max_r * 0.6, blur_reach + 3.0))
    allowed = dist_out <= r_expand
    refined_bin = ((alpha_s >= 0.5) & allowed) | (dist_in > r_shrink)
    refined_u8 = refined_bin.astype(np.uint8) * 255

    if refined_u8[fy, fx] == 0:
        ys, xs = np.nonzero(refined_u8 & m0)
        if len(ys) == 0:
            return None, None
        j = int(np.argmin((xs - fx) ** 2 + (ys - fy) ** 2))
        fx, fy = int(xs[j]), int(ys[j])
    found = _seed_component_bbox(refined_u8, fx, fy)
    if found is None:
        return None, None
    sub_c, (bx0, by0, bx1, by1) = found
    comp = np.zeros((ch, cw), np.uint8)
    comp[by0:by1, bx0:bx1] = sub_c
    if cv2.countNonZero(comp) < 12:
        return None, None

    if comp[0].any() or comp[-1].any() or comp[:, 0].any() or comp[:, -1].any():
        return None, None

    a0 = float(cv2.countNonZero(m0))
    a1 = float(cv2.countNonZero(comp))
    if not (0.55 < a1 / max(a0, 1.0) < 1.8):
        return None, None

    poly = _marching_squares_outer(alpha_s, comp, level=0.5)
    if poly is None or len(poly) < 3:
        return None, None
    return poly, comp


def _merge_with_union(
    new_poly: np.ndarray,
    polys_in: list[np.ndarray],
    w0: int,
    h0: int,
    max_points: int,
) -> list[np.ndarray]:
    """Объединяет новую область с касающимися из union, не искажая отдельные непересекающиеся части."""
    gap = max(4.0, 0.005 * min(h0, w0))
    n_lo = new_poly.min(axis=0)
    n_hi = new_poly.max(axis=0)

    def _raster(poly: np.ndarray, x0: float, y0: float, f: float, shape: tuple[int, int]) -> np.ndarray:
        m = np.zeros(shape, np.uint8)
        q = ((poly - np.array([x0, y0])) + 0.5) * f - 0.5
        cv2.fillPoly(m, [np.round(q * 16).astype(np.int32)], 255, lineType=cv2.LINE_8, shift=4)
        return m

    touching: list[np.ndarray] = []
    disjoint: list[np.ndarray] = []
    for p in polys_in:
        p_lo, p_hi = p.min(axis=0), p.max(axis=0)
        if (p_hi[0] < n_lo[0] - gap or p_lo[0] > n_hi[0] + gap
                or p_hi[1] < n_lo[1] - gap or p_lo[1] > n_hi[1] + gap):
            disjoint.append(p)
            continue
        # Проверяем фактическое касание/перекрытие с учётом узкого шва
        bx0 = max(0.0, float(min(n_lo[0], p_lo[0])) - gap - 4)
        by0 = max(0.0, float(min(n_lo[1], p_lo[1])) - gap - 4)
        bx1 = min(float(w0), float(max(n_hi[0], p_hi[0])) + gap + 4)
        by1 = min(float(h0), float(max(n_hi[1], p_hi[1])) + gap + 4)
        f = min(1.0, 800.0 / max(bx1 - bx0, by1 - by0, 1.0))
        cw = max(4, int(math.ceil((bx1 - bx0) * f)))
        ch = max(4, int(math.ceil((by1 - by0) * f)))
        m_n = _raster(new_poly, bx0, by0, f, (ch, cw))
        m_p = _raster(p, bx0, by0, f, (ch, cw))
        ks = max(3, int(round(gap * f)) | 1)
        ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks))
        if np.any(cv2.dilate(m_n, ker) & m_p):
            touching.append(p)
        else:
            disjoint.append(p)

    disjoint_sorted = sorted(disjoint, key=polygon_area, reverse=True)
    if not touching:
        return [new_poly] + disjoint_sorted

    all_pts = np.vstack([new_poly] + touching)
    lo = all_pts.min(axis=0)
    hi = all_pts.max(axis=0)
    pad = gap + 8.0
    X0, Y0 = max(0.0, math.floor(lo[0] - pad)), max(0.0, math.floor(lo[1] - pad))
    X1, Y1 = min(float(w0), math.ceil(hi[0] + pad)), min(float(h0), math.ceil(hi[1] + pad))
    f_u = min(2.0, 1800.0 / max(X1 - X0, Y1 - Y0, 1.0))
    cw = max(8, int(math.ceil((X1 - X0) * f_u)))
    ch = max(8, int(math.ceil((Y1 - Y0) * f_u)))

    m_new = _raster(new_poly, X0, Y0, f_u, (ch, cw))
    m_old = np.zeros((ch, cw), np.uint8)
    for p in touching:
        m_old = np.maximum(m_old, _raster(p, X0, Y0, f_u, (ch, cw)))

    combined = np.maximum(m_new, m_old)
    # Закрываем щель исключительно в зоне стыка между новой и старой областями, не сглаживая остальные края
    ks = max(3, int(round(gap * 1.5 * f_u)) | 1)
    k_seam = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ks, ks))
    seam_zone = (cv2.dilate(m_new, k_seam) > 0) & (cv2.dilate(m_old, k_seam) > 0)
    closed = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, k_seam)
    merged = np.where(seam_zone, np.maximum(combined, closed), combined).astype(np.uint8)
    merged = _fill_holes(merged)

    field = cv2.GaussianBlur(merged.astype(np.float32) / 255.0, (0, 0), 0.7)
    mp = _marching_squares_outer(field, merged, level=0.5)
    if mp is not None and len(mp) >= 3:
        simp = _simplify_poly(mp, max_points)
        merged_poly = (simp + 0.5) / f_u - 0.5 + np.array([X0, Y0])
        merged_poly[:, 0] = np.clip(merged_poly[:, 0], 0.0, max(0.0, w0 - 1.0))
        merged_poly[:, 1] = np.clip(merged_poly[:, 1], 0.0, max(0.0, h0 - 1.0))
        return [merged_poly] + disjoint_sorted

    return [new_poly] + touching + disjoint_sorted


def autocontour(bgr: np.ndarray, seed_xy, tolerance: float = 25.0, max_points: int = 300, union=None) -> dict:
    if bgr.ndim == 2:
        bgr = cv2.cvtColor(bgr, cv2.COLOR_GRAY2BGR)
    h0, w0 = bgr.shape[:2]
    try:
        sx0, sy0 = float(seed_xy[0]), float(seed_xy[1])
    except (TypeError, ValueError, IndexError):
        raise bad_input("BAD_POINT", "point: ожидается [x, y]")
    if not (0 <= sx0 < w0 and 0 <= sy0 < h0):
        raise bad_input("POINT_OUTSIDE", "Точка клика вне изображения")
    tol = float(np.clip(tolerance, 1, 100))
    polys_in: list[np.ndarray] = []
    for poly in union or []:
        p = np.asarray(poly, dtype=np.float64)
        if p.ndim != 2 or p.shape[1] != 2 or len(p) < 3:
            raise bad_input("BAD_POINTS", "union: каждая область — список точек [[x, y], ...], минимум 3")
        polys_in.append(p)

    # 1) Первичный адаптивный поиск на уменьшенной копии
    small, s = resize_max(bgr, COARSE_SIDE)
    h, w = small.shape[:2]
    sx = int(np.clip(round((sx0 + 0.5) * s - 0.5), 0, w - 1))
    sy = int(np.clip(round((sy0 + 0.5) * s - 0.5), 0, h - 1))

    comp_s, snr = _discover_region(small, sx, sy, tol)
    if comp_s is None or cv2.countNonZero(comp_s) < 4:
        raise bad_input("NOTHING_FOUND", "Не удалось выделить объект — попробуйте другую точку или tolerance")

    frac = float(cv2.countNonZero(comp_s)) / (h * w)
    cnts_s, _ = cv2.findContours(comp_s, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts_s:
        raise bad_input("NOTHING_FOUND", "Не удалось выделить объект — попробуйте другую точку или tolerance")
    main_cnt = max(cnts_s, key=cv2.contourArea)
    coarse_poly = _simplify_poly(main_cnt.reshape(-1, 2).astype(np.float64), max_points)
    best_poly = (coarse_poly + 0.5) / s - 0.5

    # 2) Уточнение на полном разрешении в окне вокруг объекта (субпиксельный контур α = 0,5 в линейном RGB)
    if frac < 0.5 and snr > 0:
        ys, xs = np.nonzero(comp_s)
        x_lo, x_hi = (float(xs.min()) + 0.5) / s - 0.5, (float(xs.max()) + 0.5) / s - 0.5
        y_lo, y_hi = (float(ys.min()) + 0.5) / s - 0.5, (float(ys.max()) + 0.5) / s - 0.5
        span = max(x_hi - x_lo, y_hi - y_lo)
        pad = max(36.0, 0.28 * span, 24.0 / s)
        X0, Y0 = int(max(0, math.floor(x_lo - pad))), int(max(0, math.floor(y_lo - pad)))
        X1, Y1 = int(min(w0, math.ceil(x_hi + pad + 1))), int(min(h0, math.ceil(y_hi + pad + 1)))
        crop = bgr[Y0:Y1, X0:X1]
        f = min(1.0, FINE_SIDE / max(crop.shape[:2]))
        if f < 1.0:
            crop = cv2.resize(crop, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        ch, cw = crop.shape[:2]

        scale_c2s = s / f
        tx = (X0 + 0.5 / f - 0.5) * s - 0.5
        ty = (Y0 + 0.5 / f - 0.5) * s - 0.5
        M_c2s = np.array([[scale_c2s, 0.0, tx], [0.0, scale_c2s, ty]], dtype=np.float32)
        init_crop = (cv2.warpAffine(comp_s, M_c2s, (cw, ch), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP) >= 128).astype(np.uint8) * 255

        fx = int(np.clip(round((sx0 - X0 + 0.5) * f - 0.5), 0, cw - 1))
        fy = int(np.clip(round((sy0 - Y0 + 0.5) * f - 0.5), 0, ch - 1))

        sub_poly, comp_f = _refine_crop_subpixel(crop, init_crop, fx, fy, snr)
        if sub_poly is not None and comp_f is not None:
            simp = _simplify_poly(sub_poly, max_points)
            best_poly = (simp + 0.5) / f - 0.5 + np.array([X0, Y0])
            frac = (float(cv2.countNonZero(comp_f)) / (f * f)) / (h0 * w0)

    best_poly[:, 0] = np.clip(best_poly[:, 0], 0.0, max(0.0, w0 - 1.0))
    best_poly[:, 1] = np.clip(best_poly[:, 1], 0.0, max(0.0, h0 - 1.0))

    if polys_in:
        polys = _merge_with_union(best_poly, polys_in, w0, h0, max_points)
        frac = sum(polygon_area(p) for p in polys) / max(float(h0 * w0), 1.0)
    else:
        polys = [best_poly]

    polys = [p for p in polys if len(p) >= 3]
    if not polys:
        raise bad_input("NOTHING_FOUND", "Выделенная область слишком мала")
    pts = polys[0]

    warnings = []
    if frac > 0.5:
        warnings.append({"code": "FLOOD_TOO_BIG", "message": "Выделилась слишком большая область (вероятно, фон). Уменьшите tolerance."})
    if frac < 0.0005:
        warnings.append({"code": "FLOOD_TOO_SMALL", "message": "Выделилась очень маленькая область. Увеличьте tolerance."})
    return {
        "points_px": pts.round(2).tolist(),
        "contours_px": [p.round(2).tolist() for p in polys],
        "image_fraction": frac,
        "warnings": warnings,
    }
