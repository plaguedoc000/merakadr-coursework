"""Размер листа зашит в ID угловых меток. Печать только без масштабирования."""

import io

import cv2
import numpy as np
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas

from .geometry import apply_transform, build_calibration
from .imaging import resize_max

PAGES = {"A5": (148, 210), "A4": (210, 297), "A3": (297, 420), "Letter": (215.9, 279.4)}
DICTIONARY = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
SIZE = 18


def layout(paper):
    w, h = PAGES[paper]
    start = 10 + list(PAGES).index(paper) * 4
    return {
        start + i: np.array([x, y]) + SIZE * np.array([[0, 0], [1, 0], [1, 1], [0, 1]])
        for i, (x, y) in enumerate([(10, 10), (w - 28, 10), (w - 28, h - 28), (10, h - 28)])
    }


def frame_pdf(paper, grid):
    w, h = PAGES[paper]
    output = io.BytesIO()
    pdf = Canvas(output, pagesize=(w * mm, h * mm), invariant=True)
    pdf.setTitle(f"MeraKadr {paper} 100%")
    pdf.scale(mm, mm)
    pdf.setFont("Helvetica", 3)
    pdf.drawCentredString(w / 2, h - 17, f"MeraKadr   /   {paper}   /   Print at 100%")
    pdf.drawCentredString(w / 2, 13, "50 mm")
    pdf.setLineWidth(0.25)
    pdf.line(w / 2 - 25, 20, w / 2 + 25, 20)
    for x in (w / 2 - 25, w / 2 + 25):
        pdf.line(x, 18, x, 22)
    for code, corners in layout(paper).items():
        marker = cv2.aruco.generateImageMarker(DICTIONARY, code, 6)
        for i, j in zip(*np.where(marker == 0)):
            pdf.rect(float(corners[0, 0] + j * 3), float(h - corners[0, 1] - (i + 1) * 3), 3, 3, stroke=0, fill=1)
    if grid:
        pdf.setStrokeColorRGB(0.52, 0.68, 0.84)
        for x in range(15, int(w - 14)):
            pdf.setLineWidth(0.2 if (x - 15) % 10 == 0 else 0.07)
            pdf.line(x, 35, x, h - 35)
        for y in range(35, int(h - 34)):
            pdf.setLineWidth(0.2 if (y - 35) % 10 == 0 else 0.07)
            pdf.line(15, y, w - 15, y)
    pdf.showPage()
    pdf.save()
    return output.getvalue()


def detect_frame(gray):
    small, s = resize_max(gray, 2200)
    params = cv2.aruco.DetectorParameters()
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    corners, ids, _ = cv2.aruco.ArucoDetector(DICTIONARY, params).detectMarkers(small)
    if ids is None:
        return None
    detected = {int(i): (c[0] + 0.5) / s - 0.5 for c, i in zip(corners, ids.ravel())}
    for paper, (w, h) in PAGES.items():
        marks = layout(paper)
        if not marks.keys() <= detected.keys():
            continue
        src = np.vstack([detected[k] for k in marks])
        dst = np.vstack(list(marks.values()))
        H, _ = cv2.findHomography(src, dst, 0)
        if H is None or np.linalg.norm(apply_transform(H, src) - dst, axis=1).max() > 1:
            continue
        side = w - 38
        mid = np.array([w / 2, h / 2])
        square = mid + side / 2 * np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]])
        plane = dict(source="frame", homography=H.tolist(), span_px=float(np.ptp(src[:, 0])))
        cal = build_calibration(
            apply_transform(np.linalg.inv(H), square),
            side,
            method="auto",
            plane=plane,
            image_size=gray.shape[::-1],
        )
        cal.update(reference="frame", paper=paper)
        return cal
    return None
