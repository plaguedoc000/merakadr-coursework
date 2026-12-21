"""Метрическая линейка и подписанная микроскопическая шкала. OCR целиком локальный."""

import math
import re
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from tesserocr import PyTessBaseAPI, PSM

from .geometry import build_segment_calibration
from .imaging import resize_max

DATA = str(Path(__file__).with_name("tessdata"))
UNITS = {"nm": 1e-6, "нм": 1e-6, "um": 0.001, "мкм": 0.001, "mm": 1.0, "мм": 1.0, "cm": 10.0, "см": 10.0}


def _text(ocr, region, mode=PSM.SINGLE_LINE):
    if min(region.shape) < 4:
        return ""
    scale = min(5.0, max(0.5, 120 / region.shape[0]))
    region = cv2.resize(region, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    gray = cv2.threshold(region, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
    if np.median(gray) < 127:
        gray = 255 - gray
    ocr.SetPageSegMode(mode)
    ocr.SetImage(Image.fromarray(gray))
    return ocr.GetUTF8Text().strip()


def parse_label(text):
    text = text.lower().replace("µ", "u").replace("μ", "u").replace(",", ".")
    match = re.search(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(нм|мкм|мм|см|nm|um|mm|cm)\b", text)
    if match:
        length = float(match[1]) * UNITS[match[2]]
        if 1e-9 <= length <= 10000:
            return length


def _calibrate(ref, segment, length, label):
    cal = build_segment_calibration(segment, length, sigma_px=0.6)
    cal.update(method="auto", reference=ref, label=label)
    cal["warnings"].append(
        dict(code="VERIFY_SCALE", message="Проверьте подпись и концы шкалы. Наклон по одной оси не определяется.")
    )
    return cal


def _isolated_label(ocr, region, thick, white):
    # Надпись с обводкой на неоднородной подложке. Буквы и цифры
    # обычно одного цвета с заливкой шкалы. Сохраняем десятичную точку.
    ink = region if white else 255 - region
    count, ids, stats, _ = cv2.connectedComponentsWithStats((ink > 225).astype(np.uint8))
    glyphs = []
    for i, (x, y, w, h, area) in enumerate(stats):
        if (
            i
            and x > 0
            and y > 0
            and 0.75 * thick < h < 2.1 * thick
            and 0.15 * thick < w < thick * 2.7
            and area > 0.22 * thick**2
        ):
            glyphs.append(i)
    if not 3 <= len(glyphs) <= 12:
        return ""
    left = min(stats[i, 0] for i in glyphs)
    right = max(stats[i, 0] for i in glyphs)
    baseline = np.median([stats[i, 1] + stats[i, 3] for i in glyphs])
    for i, (x, y, w, h, area) in enumerate(stats):
        if (
            left < x < right
            and abs(y + h - baseline) <= 0.32 * thick
            and 2 <= w <= 0.48 * thick
            and 2 <= h < 0.6 * thick
            and area >= 5
        ):
            glyphs.append(i)
    chars = np.isin(ids, glyphs).astype(np.uint8) * 255
    im = 255 - cv2.copyMakeBorder(chars, 10, 10, 10, 10, cv2.BORDER_CONSTANT)
    ocr.SetVariable("tessedit_char_whitelist", "0123456789.,umnµμ")
    try:
        for mode in (PSM.SINGLE_LINE, PSM.SINGLE_WORD):
            label = _text(ocr, im, mode)
            if parse_label(label):
                return label
    finally:
        ocr.SetVariable("tessedit_char_whitelist", "")
    return ""


def scale_bar(gray):
    image, s = resize_max(gray, 2200)
    h, w = image.shape
    candidates = []
    for white, layer in [(True, image), (False, 255 - image)]:
        mask = cv2.threshold(layer, 0, 255, cv2.THRESH_OTSU)[1]
        contours = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
        for c in contours:
            x, y, length, thick = cv2.boundingRect(c)
            if (
                mask[y + thick // 2, x + length // 2]
                and max(18, 0.025 * w) <= length < 0.75 * w
                and 2 <= thick <= 0.15 * length
                and cv2.contourArea(c) >= 0.82 * (length - 1) * (thick - 1)
            ):
                candidates.append((length, x, y, thick, white))
    if not candidates:
        return None
    with PyTessBaseAPI(path=DATA, lang="eng+rus") as ocr:
        for length, x, y, thick, white in sorted(candidates, reverse=True)[:5]:
            span = max(36, min(160, round(length * 0.65)))
            a, b = max(0, x - length // 2), min(w, x + length * 3 // 2)
            for above, region in [
                (True, image[max(0, y - span) : y, a:b]),
                (False, image[y + thick : y + thick + span, a:b]),
            ]:
                if not region.size or region.std() < 5:
                    continue
                label = _text(ocr, region)
                distance = parse_label(label)
                if not distance:
                    label = _text(ocr, region[2:-2])
                    distance = parse_label(label)
                if not distance and thick >= 6:
                    left, right = max(0, int(x - length * 0.1)), x + int(length * 1.1)
                    band = (
                        image[max(0, y - 4 * thick) : max(0, y - 4), left:right]
                        if above
                        else image[y + thick + 4 : y + 5 * thick, left:right]
                    )
                    if band.size:
                        label = _isolated_label(ocr, band, thick, white)
                        distance = parse_label(label)
                if distance:
                    cy = y + (thick - 1) / 2
                    return _calibrate(
                        "scale_bar", np.array([[x - 0.5, cy], [x + length - 0.5, cy]]) / s, distance, label
                    )
    return None


def _ticks(gray):
    # Ищем штрихи в соседстве друг с другом. Ряды могут быть повёрнуты.
    mask = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12)
    contours = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
    ticks = []
    for contour in contours:
        x, y, w, h = cv2.boundingRect(contour)
        if max(w, h) < 8 or max(w, h) > max(gray.shape) * 0.18:
            continue
        (x, y), (a, b), angle = cv2.minAreaRect(contour)
        width, length = sorted((a, b))
        if not (1 <= width and 2.4 * width < length < 35 * width and cv2.contourArea(contour) > 0.63 * a * b):
            continue
        theta = math.radians(angle + (90 if a > b else 0))
        ticks.append([x, y, width, length, math.cos(theta), math.sin(theta)])
    return np.array(sorted(ticks, key=lambda t: -t[3])[:2500])


def _ticks_directional(gray):
    """Извлекает тонкие штрихи шкалы через 1D направленный black-hat, отделяя их от сплошного края линейки."""
    all_ticks = []
    for deg in (0, 45, 90, 135):
        rad = math.radians(deg)
        c_ang, s_ang = math.cos(rad), math.sin(rad)
        kernel = np.zeros((13, 13), np.uint8)
        for t in range(-6, 7):
            kernel[int(round(6 + t * s_ang)), int(round(6 + t * c_ang))] = 1
        bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, kernel)
        thr = max(16.0, float(np.percentile(bh, 98.5)) * 0.45)
        mask = (bh > thr).astype(np.uint8) * 255
        contours = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]
        for contour in contours:
            x, y, w, h = cv2.boundingRect(contour)
            if max(w, h) < 8 or max(w, h) > max(gray.shape) * 0.18:
                continue
            (cx, cy), (a, b), angle = cv2.minAreaRect(contour)
            width, length = sorted((a, b))
            if not (1 <= width <= 14 and 2.2 * width < length < 40 * width and cv2.contourArea(contour) > 0.50 * a * b):
                continue
            theta = math.radians(angle + (90 if a > b else 0))
            ux, uy = math.cos(theta), math.sin(theta)
            if abs(ux * c_ang + uy * s_ang) < 0.82:
                continue
            all_ticks.append([cx, cy, width, length, ux, uy])
    return np.array(sorted(all_ticks, key=lambda t: -t[3])[:3000], dtype=np.float64) if all_ticks else np.empty((0, 6))


def _row_length_periodicity(lengths, indices):
    def mod_score(m):
        best_s = 0.0
        for phase in range(m):
            hi = lengths[indices % m == phase]
            lo = lengths[indices % m != phase]
            if len(hi) >= 2 and len(lo) >= 4:
                med_lo = max(1.0, float(np.median(lo)))
                best_s = max(best_s, float((np.median(hi) - med_lo) / med_lo))
        return best_s

    return {"m5": mod_score(5), "m10": mod_score(10), "m4": mod_score(4), "m8": mod_score(8)}


def _rows(ticks, max_rows=6, min_count=8):
    if len(ticks) < min_count:
        return []
    ticks = np.asarray(ticks, dtype=np.float64)
    ticks = ticks[np.argsort(-ticks[:, 3])[:3500]]
    used = np.zeros(len(ticks), dtype=bool)
    found = []
    for _ in range(max_rows):
        avail = np.flatnonzero(~used)
        if len(avail) < min_count:
            break
        sub = ticks[avail]
        best = None
        best_score = 0
        for tick in sub:
            x, y, w, h, dx, dy = tick
            direction = np.array([dx, dy])
            normal = np.array([-dy, dx])
            diff = sub[:, :2] - [x, y]
            along = diff @ direction
            cross = diff @ normal
            use = (
                (np.abs(cross) < max(6.0, 0.45 * h))
                & (np.abs(sub[:, 4:] @ direction) > 0.985)
                & (sub[:, 3] > 0.40 * h)
                & (sub[:, 3] < 2.2 * h)
                & (sub[:, 2] > 0.40 * w)
                & (sub[:, 2] < 2.4 * w)
            )
            if use.sum() < max(min_count, best_score):
                continue
            idx = np.flatnonzero(use)
            idx = idx[np.argsort(along[idx])]
            keep = [idx[0]]
            for k_i in idx[1:]:
                if along[k_i] - along[keep[-1]] > max(2.0, 0.7 * w):
                    keep.append(k_i)
            idx = np.array(keep)
            if len(idx) < max(min_count, best_score):
                continue
            d = np.diff(along[idx])
            pitch = float(np.median(d))
            if not (max(3.5, 1.3 * w) < pitch < max(h * 2.5, 120)):
                continue
            splits = np.split(
                idx, np.flatnonzero((d > 2.35 * pitch) | (np.abs(d / pitch - np.rint(d / pitch)) > 0.24)) + 1
            )
            for r_idx in splits:
                if len(r_idx) < min_count or len(r_idx) <= best_score:
                    continue
                p = sub[r_idx, :2]
                indices = np.r_[0, np.cumsum(np.rint(np.diff(along[r_idx]) / pitch))]
                step, origin = np.polyfit(indices, p, 1)
                errors = np.linalg.norm(p - (origin + indices[:, None] * step), axis=1)
                if np.median(errors) > 0.3 * pitch:
                    continue
                best_score = len(r_idx)
                best = (origin, step, int(indices[-1]), int(best_score), sub[r_idx, 3], indices.astype(int))
        if best is None:
            break
        origin, step, n_steps, count, lengths, indices = best
        pitch = float(np.linalg.norm(step))
        direction = step / pitch
        normal = np.array([-direction[1], direction[0]])
        diff_all = ticks[:, :2] - origin
        near = (np.abs(diff_all @ normal) < max(18.0, 1.8 * float(np.median(lengths)))) & (
            np.abs(ticks[:, 4:] @ direction) > 0.95
        )
        used |= near
        found.append((origin, step, n_steps, count, _row_length_periodicity(lengths, indices)))
    return found


def _row(ticks):
    rows = _rows(ticks, max_rows=1, min_count=8)
    if not rows:
        return None
    origin, step, n_steps, count, _ = rows[0]
    return origin, step, n_steps, count


def _division(ocr, crop):
    binary = cv2.adaptiveThreshold(crop, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 25)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(binary)
    parts = []
    for i in range(1, count):
        x, y, w, h, area = (int(v) for v in stats[i])
        if 5 <= w <= 41 and 9 <= h <= 44 and area > 40 and x and y:
            parts.append((x + w / 2, (labels[y : y + h, x : x + w] == i).astype(np.uint8) * 255))
    if not 3 <= len(parts) <= 60:
        return None
    parts.sort(key=lambda t: t[0])
    best = None
    ocr.SetVariable("tessedit_char_whitelist", "0123456789")
    try:
        # Часто цифры повёрнуты на 90° относительно шкалы.
        for k in range(4):
            strip = np.full((68, 64 * len(parts) + 20), 255, np.uint8)
            for i, (_, glyph) in enumerate(parts):
                glyph = np.rot90(glyph, k)
                h, w = glyph.shape
                y, x = (68 - h) // 2, 10 + 64 * i + (64 - w) // 2
                strip[y : y + h, x : x + w] -= glyph
            ocr.SetPageSegMode(PSM.SINGLE_LINE)
            ocr.SetImage(Image.fromarray(strip))
            ocr.Recognize()
            it = ocr.GetIterator()
            if not it:
                continue
            numbers = []
            from tesserocr import RIL

            while True:
                try:
                    box = it.BoundingBox(RIL.SYMBOL)
                    digit = it.GetUTF8Text(RIL.SYMBOL)
                    if box and digit and digit.isdigit():
                        index = int(((box[0] + box[2]) / 2 - 10) // 64)
                        if 0 <= index < len(parts):
                            numbers.append((parts[index][0], int(digit)))
                except RuntimeError:
                    pass
                if not it.Next(RIL.SYMBOL):
                    break
            matches = []
            for (x, a), (y, b) in zip(numbers, numbers[1:]):
                if abs(a - b) == 1 and 2 <= (y - x) / 12 <= 25:
                    matches.append(round((y - x) / 12))
            if len(matches) >= 2:
                step = int(np.median(matches))
                valid = sum(abs(v - step) <= 1 for v in matches)
                if valid >= 2 and (not best or valid > best[0]):
                    runs = []
                    for pos, digit in numbers:
                        if (
                            not runs
                            or abs(runs[-1][-1][1] - digit) != 1
                            or abs((pos - runs[-1][-1][0]) / 12 - step) > 1
                        ):
                            runs.append([])
                        runs[-1].append((pos, digit))
                    run = max(runs, key=len)
                    if len(run) >= 3:
                        best = (valid, step, " ".join(str(a) for _, a in run))
    finally:
        ocr.SetVariable("tessedit_char_whitelist", "")
    return best


def _read_ruler_label(ocr, image, origin, step, n):
    """Читает подписи с обеих сторон ряда (расширенная полоса 150 px) и в 4 поворотах."""
    pitch = float(np.linalg.norm(step))
    direction = step / pitch
    norm = np.array([-direction[1], direction[0]])
    scale = 12 / pitch
    label = ""
    division = None
    strip_w = max(64, int((n + 8) * 12))
    for sign in (1, -1):
        start = origin - 4 * step + sign * norm * 1.5 * pitch
        M = np.stack((direction, sign * norm)) * scale
        crop = cv2.warpAffine(image, np.column_stack((M, -M @ start)), (strip_w, 150), borderValue=255)
        if sign < 0:
            crop = cv2.flip(crop, 1)
        division = _division(ocr, crop)
        if division:
            label = division[2]
            break
        # Попробуем верхнюю половину полосы ближе к штрихам и нижнюю дальше от штрихов.
        for region in (crop, crop[:100], cv2.rotate(crop, cv2.ROTATE_180)):
            if region.size == 0:
                continue
            text = _text(ocr, region, PSM.SPARSE_TEXT)
            digits = [int(x) for x in re.findall(r"\b\d{1,2}\b", text)]
            if re.search(r"cm|см|mm|мм", text.lower()) or any(
                abs(a - b) == 1 for a, b in zip(digits, digits[1:])
            ):
                label = " ".join(text.split())[:100]
                break
        if label:
            break
    return division, label


def _choose_metric_row(candidates):
    """Выбирает метрическую шкалу среди параллельных рядов двухсторонней линейки."""
    if not candidates:
        return None
    # Если есть пара почти параллельных рядов с отношением шагов ~1.45..2.75 (например 1/10" или 1/16" к 1 мм),
    # считаем более мелкий ряд метрическим, если OCR не подтвердил иной шаг на крупном.
    best = None
    best_score = -1e9
    for i, c in enumerate(candidates):
        origin, step, n, count, period, div, lbl, is_dir = c
        pitch = float(np.linalg.norm(step))
        direction = step / pitch
        metric_hint = max(period["m5"], period["m10"])
        imperial_hint = max(period["m4"], period["m8"])
        score = count * 1.0 + (15.0 if metric_hint > imperial_hint + 0.15 and metric_hint > 0.25 else 0.0)
        if div and div[1] in (5, 10, 20):
            score += 40.0 + div[0] * 5.0
        elif div and div[1] in (8, 16):
            score -= 10.0
        elif imperial_hint > metric_hint + 0.15 and imperial_hint > 0.25:
            score -= 18.0
        if not is_dir:
            score += 6.0
        for j, other in enumerate(candidates):
            if i == j:
                continue
            op = float(np.linalg.norm(other[1]))
            od = other[1] / op
            if abs(float(direction @ od)) > 0.95:
                ratio = max(pitch, op) / max(1e-6, min(pitch, op))
                if 1.45 <= ratio <= 2.75:
                    if pitch < op:
                        score += 25.0
                    elif not (div and div[1] in (5, 10, 20)):
                        score -= 25.0
        if score > best_score:
            best_score = score
            best = c
    return best


def ruler(gray):
    image, s = resize_max(gray, 2200)
    rows_std = [(r, False) for r in _rows(_ticks(image), max_rows=3, min_count=8)]
    rows_dir = [(r, True) for r in _rows(_ticks_directional(image), max_rows=6, min_count=10)]
    merged = []
    for (origin, step, n, count, period), is_dir in rows_std + rows_dir:
        if n < 8:
            continue
        pitch = float(np.linalg.norm(step))
        direction = step / pitch
        # Дедупликация совпадающих рядов из двух детекторов (берём ряд с большим числом штрихов).
        dup_idx = None
        for idx, (mo, ms, mn, mc, _, _) in enumerate(merged):
            mp = float(np.linalg.norm(ms))
            md = ms / mp
            normal = np.array([-md[1], md[0]])
            if abs(float(direction @ md)) > 0.97 and abs(float((origin - mo) @ normal)) < 1.5 * max(pitch, mp):
                if 0.88 <= pitch / mp <= 1.12:
                    dup_idx = idx
                    break
        if dup_idx is not None:
            if count > merged[dup_idx][3]:
                merged[dup_idx] = (origin, step, n, count, period, is_dir)
        else:
            merged.append((origin, step, n, count, period, is_dir))
    if not merged:
        return None
    candidates = []
    with PyTessBaseAPI(path=DATA, lang="eng+rus") as ocr:
        for origin, step, n, count, period, is_dir in merged:
            div, lbl = _read_ruler_label(ocr, image, origin, step, n)
            if is_dir and not div and not lbl and max(period["m5"], period["m10"], period["m4"], period["m8"]) < 0.18:
                continue
            candidates.append((origin, step, n, count, period, div, lbl, is_dir))
    chosen = _choose_metric_row(candidates)
    if chosen is None:
        return None
    origin, step, n, count, _, division, label, _ = chosen
    pitch = float(np.linalg.norm(step))
    imperial = False
    if division and division[1] in (5, 10, 20):
        unit = 10.0 / division[1]
    elif division and division[1] in (8, 16):
        unit = 25.4 / division[1]
        imperial = True
    else:
        unit = 1.0
    cal = _calibrate("ruler", np.stack((origin, origin + n * step)) / s, float(n * unit), label)
    cal.update(ticks=count, pitch_mm=unit, pitch_px=float(pitch / s), steps=int(n))
    if imperial:
        cal["warnings"].append(
            dict(code="IMPERIAL_SCALE", message="Распознана дюймовая шкала (переведено в мм). Проверьте единицы линейки.")
        )
    elif not label:
        cal["warnings"].append(
            dict(code="UNREADABLE_TICKS", message="Цифры не распознаны. Проверьте предполагаемый шаг 1 мм.")
        )
    return cal


def optics(meta, name, ppm, width, height):
    if (width, height) != (meta["width"], meta["height"]):
        from .errors import bad_input

        raise bad_input("PRESET_SIZE", "Разрешение отличается от пресета оптики. Проверьте кроп и увеличение.")
    span = min(width * 0.5, ppm * 1000)
    cy = height / 2
    seg = [[(width - span) / 2, cy], [(width + span) / 2, cy]]
    cal = build_segment_calibration(seg, span / ppm)
    cal.update(reference="preset", label=name)
    cal["warnings"] = [
        dict(
            code="FIXED_SETUP",
            message="Общий масштаб / пресет оптики: убедитесь, что дистанция съёмки совпадает с опорным кадром, иначе площадь исказится.",
        )
    ]
    return cal


def find_reference(gray, kind, pitch_mm=None):
    from .frames import detect_frame
    from .lattice import detect_grid

    if kind in ("frame", "smart"):
        cal = detect_frame(gray)
        if cal:
            return cal
    if kind in ("grid", "smart"):
        cal = detect_grid(gray, pitch_mm or 1)
        if cal:
            return cal
    if kind in ("ruler", "smart"):
        cal = ruler(gray)
        if cal:
            if pitch_mm:
                fixed = _calibrate("ruler", cal["segment_px"], pitch_mm * cal["steps"], cal["label"])
                fixed.update(pitch_mm=pitch_mm, steps=cal["steps"], ticks=cal["ticks"], pitch_px=cal["pitch_px"])
                return fixed
            return cal
    if kind in ("scale_bar", "smart"):
        return scale_bar(gray)
    return None
