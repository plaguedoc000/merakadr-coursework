"""Локальные пространственные частоты двух семейств линий → гомография без квадрата."""

import math

import cv2
import numpy as np

from .geometry import apply_transform, build_calibration
from .imaging import resize_max


def _refine_subdivision(spectrum, a, b, n):
    """Если спектр поймал крупные деления (5 мм или 10 мм), но по обеим осям
    есть выраженный конструктивный пик мелких 1-мм линий (5× или 10×),
    уточняем базис до мелкой сетки, не затрагивая однородные сетки."""
    c = n // 2

    def local_peak(vec):
        x, y = int(round(c + vec[0])), int(round(c + vec[1]))
        if not (3 <= x < n - 3 and 3 <= y < n - 3):
            return None, None
        patch = spectrum[y - 3 : y + 4, x - 3 : x + 4]
        dy, dx = np.unravel_index(np.argmax(patch), patch.shape)
        py, px = y - 3 + dy, x - 3 + dx
        val = float(spectrum[py, px])
        p = np.log(1 + spectrum[py - 1 : py + 2, px - 1 : px + 2].astype(float))

        def peak(q):
            return 0.5 * (q[0] - q[2]) / min(-1e-8, q[0] + q[2] - 2 * q[1])

        return val, np.array([px + peak(p[1]), py + peak(p[:, 1])]) - c

    for m in (5, 10):
        refined = []
        for v in (a, b):
            if np.linalg.norm(m * v) > n * 0.44:
                break
            vm, rv = local_peak(m * v)
            v_prev, _ = local_peak((m - 1) * v)
            v_prev2, _ = local_peak((m - 2) * v)
            v_next, _ = local_peak((m + 1) * v) if np.linalg.norm((m + 1) * v) <= n * 0.46 else (None, None)
            if vm is None or v_prev is None or v_prev2 is None:
                break
            if m == 10:
                v5, _ = local_peak(5 * v)
                if v5 is not None and vm <= v5:
                    break
            neighbors = [v_prev, v_prev2] + ([v_next] if v_next is not None else [])
            if vm > 1.32 * max(neighbors) and (v_next is None or vm > 1.45 * v_next):
                refined.append(rv)
            else:
                break
        if len(refined) == 2:
            return refined[0], refined[1]
    return a, b


def _patch_spectrum(tile, window):
    n = len(tile)
    flat = tile - cv2.GaussianBlur(tile, (0, 0), 4.0)
    if np.std(flat) < 1:
        return
    # Ряд штрихов и цифр линейки тоже даёт пики по двум осям. Для сетки
    # требуем, чтобы детали занимали большую часть окна, а не узкую полосу.
    power = cv2.resize(flat**2, (8, 8), interpolation=cv2.INTER_AREA)
    if np.sqrt(power).mean() ** 2 < 0.45 * power.mean():
        return
    spectrum = np.abs(np.fft.fftshift(np.fft.fft2(flat * window))).astype(np.float32)
    peaks = spectrum == cv2.dilate(spectrum, np.ones((5, 5), np.uint8))
    y, x = np.where(peaks)
    k = np.column_stack((x, y)) - n // 2
    r = np.linalg.norm(k, axis=1)
    good = (r >= 4) & (r <= n / 4) & ((k[:, 1] > 0) | ((k[:, 1] == 0) & (k[:, 0] > 0)))
    y, x, r = y[good], x[good], r[good]
    strengths = spectrum[y, x] / np.maximum(0.15, 1 - np.exp(-2 * (4 * math.pi * r / n) ** 2)) / (r**0.33)
    if len(r) < 2:
        return
    cutoff = max(3 * np.median(spectrum), 0.13 * strengths.max())
    vectors = []
    for i in np.argsort(-strengths)[:48]:
        if strengths[i] < cutoff:
            break
        a, b = x[i], y[i]
        p = np.log(1 + spectrum[b - 1 : b + 2, a - 1 : a + 2].astype(float))

        def peak(q):
            return 0.5 * (q[0] - q[2]) / min(-1e-8, q[0] + q[2] - 2 * q[1])

        vec = np.array([a + peak(p[1]), b + peak(p[:, 1])]) - n // 2
        vectors.append(vec)
    for i, a in enumerate(vectors):
        for b in vectors[i + 1 :]:
            ratio = np.linalg.norm(a) / np.linalg.norm(b)
            if 0.56 < ratio < 1.8 and abs(a @ b) < 0.45 * np.linalg.norm(a) * np.linalg.norm(b):
                a, b = _refine_subdivision(spectrum, a, b, n)
                return np.stack((a, b)) / n


def _match(obs):
    # Знак и перестановка осей в спектре произвольны.
    best = []
    for _, base in obs:
        order = np.argsort(-abs(base[:, 0]))
        ref = base[order]
        ref = ref * np.where(np.diag(ref) < 0, -1, 1)[:, None]
        selected = []
        for pos, k in obs:
            proj = ref @ k.T
            aligned = k[np.argmax(abs(proj), axis=1)]
            aligned *= np.sign((ref * aligned).sum(axis=1))[:, None]
            if np.max(np.linalg.norm(aligned - ref, axis=1) / np.linalg.norm(ref, axis=1)) < 0.32:
                selected.append((pos, aligned))
        if len(selected) > len(best):
            best = selected
    return best


def _fit(samples):
    # Модель координат линий u(x) = A x / (1 + c x).
    # Локальная частота равна производной du/dx. Оцениваем A и c по всем окнам.
    x = np.array([p for p, _ in samples])
    observed = np.array([k for _, k in samples])
    param = np.r_[np.median(observed, axis=0).ravel(), 0.0, 0.0]

    def predict(p):
        a, c = p[:4].reshape(2, 2), p[4:]
        d = (1 + x @ c)[:, None, None]
        return a / d - (x @ a.T)[:, :, None] * c / d**2

    for _ in range(7):
        fit = predict(param)
        err = observed - fit
        weights = 1 / np.maximum(0.018, np.linalg.norm(err, axis=(1, 2)) / np.linalg.norm(param[:4]))
        jac = np.stack([(predict(param + step) - fit) * 1e6 for step in np.eye(6) * 1e-6], axis=-1)
        delta = np.linalg.lstsq(
            (jac * weights[:, None, None, None]).reshape(-1, 6), (err * weights[:, None, None]).ravel(), rcond=None
        )[0]
        param += delta
        if np.linalg.norm(param[4:]) > 0.8:
            return None
    residual = np.linalg.norm(observed - predict(param), axis=(1, 2)) / np.linalg.norm(param[:4])
    valid = residual < 0.05
    if valid.sum() < max(14, 0.55 * len(x)) or np.ptp(x[valid], axis=0).min() < 0.11:
        return None
    return (
        np.vstack([np.column_stack((param[:4].reshape(2, 2), [0, 0])), [*param[4:], 1]]),
        int(valid.sum()),
        float(np.median(residual[valid])),
    )


def detect_grid(gray, pitch_mm=1.0):
    small, s = resize_max(gray, 1800)
    h, w = small.shape
    if min(h, w) < 96:
        return None
    size = int(min(384, min(h, w) * 0.56)) // 2 * 2
    window = cv2.createHanningWindow((size, size), cv2.CV_32F)
    length = max(h, w)
    center = np.array([w, h]) * 0.5
    obs = []
    for v in np.linspace(0, h - size, 6, dtype=int):
        for u in np.linspace(0, w - size, 6, dtype=int):
            pair = _patch_spectrum(small[v : v + size, u : u + size].astype(np.float32), window)
            if pair is not None:
                obs.append(((np.array([u, v]) + size / 2 - center) / length, pair * length))
    samples = _match(obs)
    if len(samples) < 14:
        return None
    fit = _fit(samples)
    if fit is None:
        return None
    base, count, residual = fit
    H = (
        np.diag([pitch_mm, pitch_mm, 1.0])
        @ base
        @ np.array([[s / length, 0, -center[0] / length], [0, s / length, -center[1] / length], [0, 0, 1]])
    )
    if np.linalg.det(H) <= 0 or H[2, 2] < 0.35:
        return None
    H /= H[2, 2]
    inv = np.linalg.inv(H)
    steps = max(1, min(10, int(0.25 * min(w, h) * np.linalg.norm(base[0, :2]) / length)))
    side = pitch_mm * steps
    corners = apply_transform(inv, side * np.array([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]))
    plane = dict(
        source="grid",
        homography=H.tolist(),
        span_px=float(min(gray.shape)),
        patches=count,
        residual_pct=round(residual * 100, 3),
    )
    cal = build_calibration(corners, side, method="auto", plane=plane, image_size=gray.shape[::-1])
    cal.update(reference="grid", pitch_mm=pitch_mm, pitch_px=cal["px_per_mm"] * pitch_mm, steps=steps)
    cal["warnings"].append(
        dict(
            code="VERIFY_PITCH",
            message=f"Проверьте шаг видимой сетки ({pitch_mm:g} мм). "
            "Сравните с крупными делениями и убедитесь, что объект в плоскости бумаги.",
        )
    )
    return cal
