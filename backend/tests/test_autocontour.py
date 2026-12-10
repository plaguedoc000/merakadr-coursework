"""Тесты точности и устойчивости «волшебной палочки» (autocontour) на сложных реальных сценариях."""
from __future__ import annotations

import cv2
import numpy as np

from app.contour import autocontour
from app.geometry import is_self_intersecting, polygon_area


def _srgb_from_lin(lin_f: np.ndarray) -> np.ndarray:
    v = np.clip(lin_f / 255.0, 0.0, 1.0)
    s = np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(v, 1.0 / 2.4) - 0.055)
    return np.clip(np.round(s * 255.0), 0, 255).astype(np.uint8)


def _render_scene(bg_lin, mask_fn, fg_fn, *, w=800, h=600, blur=None, noise=1.5, grad_x=None, grid=False, seed=42):
    rng = np.random.default_rng(seed)
    w2, h2 = w * 2, h * 2
    yy, xx = np.mgrid[0:h2, 0:w2].astype(np.float32)
    xs, ys = (xx + 0.5) * 0.5 - 0.5, (yy + 0.5) * 0.5 - 0.5
    img2 = np.broadcast_to(np.array(bg_lin, np.float32), (h2, w2, 3)).copy()
    if grid:
        gl = (np.abs((xs + 10) % 36) < 1.1) | (np.abs((ys + 10) % 36) < 1.1)
        img2[gl] = np.array([220.0, 225.0, 220.0], np.float32)
    m2 = mask_fn(xs, ys)
    img2[m2] = fg_fn(xs, ys)[m2]
    if grad_x is not None:
        img2 = img2 * np.linspace(grad_x[0], grad_x[1], w2, dtype=np.float32)[None, :, None]
    lin = cv2.resize(img2, (w, h), interpolation=cv2.INTER_AREA)
    if blur == "dof":
        lin = cv2.GaussianBlur(lin, (0, 0), 3.5)
    elif blur == "motion":
        k = np.zeros((15, 15), np.float32)
        k[7, :] = 1.0 / 15.0
        lin = cv2.filter2D(lin, -1, k)
    bgr = np.clip(_srgb_from_lin(lin).astype(np.float32) + rng.normal(0, noise, (h, w, 3)), 0, 255).astype(np.uint8)
    y1, x1 = np.mgrid[0:h, 0:w].astype(np.float32)
    return bgr, mask_fn(x1, y1)


def _iou(poly, true_mask: np.ndarray) -> float:
    h, w = true_mask.shape
    m = np.zeros((h, w), np.uint8)
    cv2.fillPoly(m, [np.round(np.asarray(poly) * 16).astype(np.int32)], 1, lineType=cv2.LINE_8, shift=4)
    mw = m.astype(bool)
    return float((mw & true_mask).sum() / max((mw | true_mask).sum(), 1))


def test_autocontour_low_contrast_does_not_leak():
    circle = lambda x, y: (x - 400) ** 2 + (y - 300) ** 2 <= 90 ** 2
    flat = lambda c: (lambda x, y: np.broadcast_to(np.array(c, np.float32), x.shape + (3,)))
    bgr, mt = _render_scene((160, 165, 175), circle, flat((138, 144, 168)), noise=1.2)
    res = autocontour(bgr, [400, 300])
    assert not res["warnings"]
    assert _iou(res["points_px"], mt) > 0.985
    assert abs(polygon_area(np.asarray(res["points_px"])) / float(mt.sum()) - 1) < 0.015
    assert not is_self_intersecting(np.asarray(res["points_px"]))


def test_autocontour_multitone_wound_and_gradient():
    def blob(x, y):
        dx, dy = x - 400, y - 300
        ang = np.arctan2(dy, dx)
        rr = 75 + 22 * (0.5 + 0.5 * np.cos(5 * ang))
        return (dx * dx + dy * dy) <= rr * rr

    def wound_fg(x, y):
        r = np.hypot(x - 400, y - 300) / 100.0
        out = np.empty(x.shape + (3,), np.float32)
        out[..., 0] = 28 + 24 * np.clip(r, 0, 1)
        out[..., 1] = 30 + 28 * np.clip(r, 0, 1)
        out[..., 2] = 95 + 42 * np.clip(r, 0, 1)
        fib = ((x - 375) ** 2 + (y - 285) ** 2) < 20 ** 2
        out[fib] = np.array([45.0, 95.0, 145.0], np.float32)
        return out

    bgr, mt = _render_scene((130, 150, 185), blob, wound_fg, noise=2.0, grad_x=(0.85, 1.15))
    res = autocontour(bgr, [400, 300])
    assert _iou(res["points_px"], mt) > 0.98
    assert abs(polygon_area(np.asarray(res["points_px"])) / float(mt.sum()) - 1) < 0.02


def test_autocontour_anisotropic_motion_blur_and_dof():
    circle = lambda x, y: (x - 400) ** 2 + (y - 300) ** 2 <= 95 ** 2
    flat = lambda c: (lambda x, y: np.broadcast_to(np.array(c, np.float32), x.shape + (3,)))
    for kind in ("motion", "dof"):
        bgr, mt = _render_scene((180, 185, 185), circle, flat((35, 55, 110)), blur=kind)
        res = autocontour(bgr, [400, 300])
        assert _iou(res["points_px"], mt) > 0.985, kind
        assert abs(polygon_area(np.asarray(res["points_px"])) / float(mt.sum()) - 1) < 0.015, kind


def test_autocontour_concave_star_and_grid_background():
    def star(x, y):
        dx, dy = x - 400, y - 300
        ang = np.arctan2(dy, dx)
        rr = 45 + 65 * (0.5 + 0.5 * np.cos(7 * ang))
        return (dx * dx + dy * dy) <= rr * rr

    flat = lambda c: (lambda x, y: np.broadcast_to(np.array(c, np.float32), x.shape + (3,)))
    bgr_star, mt_star = _render_scene((200, 200, 200), star, flat((30, 75, 40)))
    r_star = autocontour(bgr_star, [400, 300])
    assert _iou(r_star["points_px"], mt_star) > 0.98
    assert not is_self_intersecting(np.asarray(r_star["points_px"]))

    circle = lambda x, y: (x - 400) ** 2 + (y - 300) ** 2 <= 85 ** 2
    bgr_grid, mt_grid = _render_scene((45, 70, 40), circle, flat((40, 180, 220)), grid=True)
    r_grid = autocontour(bgr_grid, [400, 300])
    assert _iou(r_grid["points_px"], mt_grid) > 0.985
    assert abs(polygon_area(np.asarray(r_grid["points_px"])) / float(mt_grid.sum()) - 1) < 0.015


def test_autocontour_uniform_background_warns_flood_too_big():
    empty = lambda x, y: np.zeros_like(x, bool)
    flat = lambda c: (lambda x, y: np.broadcast_to(np.array(c, np.float32), x.shape + (3,)))
    bgr, _ = _render_scene((185, 188, 188), empty, flat((185, 188, 188)), noise=1.8, grad_x=(0.95, 1.05))
    res = autocontour(bgr, [400, 300])
    assert any(w["code"] == "FLOOD_TOO_BIG" for w in res["warnings"])
