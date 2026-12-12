"""Оригинальные значения TIFF храним в самом TIFF. PNG нужен только для отображения."""

import io
from pathlib import Path

import cv2
import numpy as np
import tifffile

from . import config
from .errors import AppError


def read_tiff(source: bytes | Path) -> tuple[np.ndarray, dict]:
    try:
        with tifffile.TiffFile(io.BytesIO(source) if isinstance(source, bytes) else source) as tf:
            page = tf.pages[0]
            w, h = page.imagewidth, page.imagelength
            if (
                not w
                or not h
                or w * h > config.MAX_IMAGE_PIXELS
                or page.nbytes > config.MAX_TIFF_DECODED_MB * 1024**2
            ):
                raise AppError("IMAGE_TOO_LARGE", "Слишком большой кадр TIFF", 413)
            if (
                page.dtype not in (np.dtype("uint8"), np.dtype("uint16"))
                or page.bitspersample not in (8, 16)
                or page.photometric not in (0, 1, 2)
                or page.samplesperpixel not in ((3, 4) if page.photometric == 2 else (1,))
                or page.size != w * h * page.samplesperpixel
            ):
                raise AppError("TIFF_FORMAT", "Требуется TIFF 8 или 16 бит, серый, RGB или RGBA", 415)
            orientation = int(page.tags.valueof(274, 1))
            raw = page.asarray(maxworkers=1)
            if page.planarconfig == 2:
                raw = np.moveaxis(raw, 0, -1)
            if orientation in (5, 6, 7, 8):
                raw = raw.swapaxes(0, 1)
            if orientation in (2, 3, 6, 7):
                raw = raw[:, ::-1]
            if orientation in (3, 4, 7, 8):
                raw = raw[::-1]
            try:
                has_more_pages = tf.pages[1].size > 0
            except IndexError:
                has_more_pages = False
            info = dict(
                format="TIFF",
                bit_depth=page.bitspersample,
                channels=page.samplesperpixel,
                white_zero=page.photometric == 0,
                rotated_by_exif=orientation != 1,
                exif_orientation=orientation,
                has_more_pages=has_more_pages,
            )
            return np.ascontiguousarray(raw), info
    except AppError:
        raise
    except Exception as exc:
        raise AppError("BAD_TIFF", "Не удалось прочитать TIFF или его сжатие", 415) from exc


def display_bgr(raw: np.ndarray, info: dict) -> np.ndarray:
    values = raw if raw.ndim == 2 else raw[:, :, :3]
    if values.dtype == np.uint16:
        lo, hi = int(values.min()), int(values.max())
        scale = 255 / max(1, hi - lo)
        values = cv2.convertScaleAbs(values, alpha=scale, beta=-lo * scale)
    if info.get("white_zero"):
        values = 255 - values
    return cv2.cvtColor(values, cv2.COLOR_GRAY2BGR if values.ndim == 2 else cv2.COLOR_RGB2BGR)


def roi_stats(raw: np.ndarray, rings: list[np.ndarray]) -> list[dict]:
    """Пиксели, центры которых лежат в области. Учитываем чётность вложений."""
    import shapely

    geometry = shapely.Polygon(rings[0])
    for ring in rings[1:]:
        geometry = geometry.symmetric_difference(shapely.Polygon(ring))
    x0, y0, x1, y1 = geometry.bounds
    xs = np.arange(max(0, int(x0)), min(raw.shape[1], int(x1) + 1))
    start, stop = max(0, int(y0)), min(raw.shape[0], int(y1) + 1)
    if stop <= start or not len(xs):
        return []
    bins = 1 << (raw.itemsize * 8)
    channels = 1 if raw.ndim == 2 else raw.shape[2]
    hist = np.zeros((channels, bins), np.int64)
    shapely.prepare(geometry)
    for y in range(start, stop, 256):
        ys = np.arange(y, min(y + 256, stop))[:, None]
        mask = shapely.intersects_xy(geometry, xs, ys)
        data = raw[y : y + len(ys), xs[0] : xs[-1] + 1][mask].reshape(-1, channels)
        for i in range(channels):
            hist[i] += np.bincount(data[:, i], minlength=bins)
    result = []
    for channel, counts in zip("Y" if channels == 1 else "RGBA", hist):
        n = int(counts.sum())
        if not n:
            continue
        indices = np.flatnonzero(counts)
        total = int(indices @ counts[indices])
        mean = total / n
        middle = np.searchsorted(counts.cumsum(), [(n + 1) // 2, n // 2 + 1])
        result.append(
            dict(
                channel=channel,
                count=n,
                min=int(indices[0]),
                max=int(indices[-1]),
                mean=mean,
                median=float(middle.mean()),
                raw_int_den=total,
                std=float(np.sqrt((indices - mean) ** 2 @ counts[indices] / n)),
            )
        )
    return result
