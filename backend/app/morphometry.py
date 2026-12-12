"""Геометрия непрерывных контуров в плоскости калибровки."""

import math

import numpy as np
from shapely import Polygon

from .errors import bad_input
from .geometry import (
    active_transform,
    apply_transform,
    measure_polygon,
    polygon_area,
    polygon_perimeter,
    shape_to_polygon,
)


def validate_rings(outer, holes):
    shell = Polygon(outer)
    if not shell.is_valid:
        raise bad_input("BAD_POINTS", "Граница области пересекает или касается сама себя")
    if not holes:
        return []
    if len(holes) > 100 or sum(map(len, holes)) > 20000:
        raise bad_input("TOO_MANY_POINTS", "Допускается до 100 отверстий и 20 000 внутренних точек")
    previous = []
    rings = []
    for points in holes:
        _, spec = shape_to_polygon("polygon", points)
        ring = Polygon(spec["points"])
        if not (ring.is_valid and shell.contains_properly(ring)) or any(
            p.boundary.intersects(ring.boundary) for p in previous
        ):
            raise bad_input(
                "BAD_HOLE", "Отверстия должны быть целиком внутри области, без касания и пересечения границ"
            )
        previous.append(ring)
        rings.append(spec["points"])
    return rings


def _feret(hull):
    # Вращающиеся калиперы. Для каждого ребра ищем противоположную опорную вершину.
    edge = np.roll(hull, -1, axis=0) - hull
    normals = np.column_stack((-edge[:, 1], edge[:, 0])) / np.linalg.norm(edge, axis=1)[:, None]
    longest, shortest, angle = 0.0, math.inf, 0.0
    n = len(hull)
    j = 1
    for i, normal in enumerate(normals):

        def height(k):
            return abs((hull[k % n] - hull[i]) @ normal)

        while j < i + n and height(j + 1) > height(j):
            j += 1
        shortest = min(shortest, height(j))
        for k in (i, (i + 1) % n):
            delta = hull[j % n] - hull[k]
            d = float(delta @ delta)
            if d > longest:
                longest, angle = d, math.degrees(math.atan2(delta[1], delta[0])) % 180
    return math.sqrt(longest), float(shortest), angle


def _ellipse(rings, weights, area):
    # Центральные моменты многоугольников по формуле Грина, без растеризации.
    origin = rings[0].mean(axis=0)
    moments = np.zeros(5)
    for p, w in zip(rings, weights):
        x, y = (p - origin).T
        u, v = np.roll(x, -1), np.roll(y, -1)
        cross = x * v - y * u
        cross *= w * np.sign(cross.sum())
        moments += (
            np.array(
                [
                    x + u,
                    y + v,
                    (x * x + x * u + u * u) / 2,
                    (y * y + y * v + v * v) / 2,
                    (2 * x * y + x * v + u * y + 2 * u * v) / 4,
                ]
            )
            @ cross
            / (6 * area)
        )
    x, y, xx, yy, xy = moments
    eigen, axes = np.linalg.eigh([[xx - x * x, xy - x * y], [xy - x * y, yy - y * y]])
    if eigen[0] <= 0:
        raise bad_input("DEGENERATE", "Слишком узкая область для расчёта эллипса")
    aspect = math.sqrt(eigen[1] / eigen[0])
    angle = math.degrees(math.atan2(*axes[::-1, 1])) % 180 if aspect > 1.0000001 else 0.0
    # Эквивалентный эллипс той же площади с отношением осей по моментам.
    major = 2 * math.sqrt(area * aspect / math.pi)
    return major, major / aspect, angle, aspect


def measure(cal, outer, holes):
    view = measure_polygon(cal, outer)
    raw = [outer, *(np.array(h, dtype=float) for h in holes)]
    shapes = [Polygon(r) for r in raw[1:]]
    weights = [1] + [(-1) ** (1 + sum(p.contains_properly(r) for p in shapes)) for r in shapes]
    transformed = [apply_transform(active_transform(cal), r) for r in raw]
    gross = view["area_mm2"]
    area = sum(w * polygon_area(p) for w, p in zip(weights, transformed))
    if area <= 0:
        raise bad_input("BAD_HOLE", "Нет положительной площади после вычитания отверстий")
    perimeter = sum(map(polygon_perimeter, transformed))
    hull = Polygon(transformed[0]).convex_hull
    length, width, angle = _feret(np.array(hull.exterior.coords)[:-1])
    major, minor, orientation, aspect = _ellipse(transformed, weights, area)
    bx, by = np.ptp(transformed[0], axis=0)
    view.update(
        gross_area_mm2=gross,
        area_mm2=area,
        area_cm2=area / 100,
        perimeter_mm=perimeter,
        holes_area_mm2=gross - area,
        holes_pct=100 * (gross - area) / gross,
        holes_count=weights.count(-1),
        feret_max_mm=length,
        feret_min_mm=width,
        feret_angle_deg=angle,
        bbox_width_mm=float(bx),
        bbox_height_mm=float(by),
        ellipse_major_mm=major,
        ellipse_minor_mm=minor,
        ellipse_angle_deg=orientation,
        aspect_ratio=aspect,
        circularity=min(1.0, 4 * math.pi * area / perimeter**2),
        roundness=1 / aspect,
        solidity=min(1.0, area / hull.area),
    )
    if holes:
        view["area_px"] = sum(w * polygon_area(p) for w, p in zip(weights, raw))
        for key, transform in (("area_mm2_scale_only", "affine"), ("area_mm2_perspective", "homography")):
            if view[key] is not None:
                view[key] = sum(
                    w * polygon_area(apply_transform(np.array(cal[transform]), p)) for w, p in zip(weights, raw)
                )
    return view
