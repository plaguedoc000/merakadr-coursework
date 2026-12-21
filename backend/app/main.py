"""МераКадр — бэкенд для измерения площади по фото с эталоном (кейс 03, Обнинский хакатон 2026).

Запуск:  uvicorn app.main:app --reload --port 8000
Документация API в браузере:  http://localhost:8000/api/docs
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Literal, Optional

from fastapi import FastAPI, File, Form, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field

from . import batches, config, preclinical, segmentation, service
from .contour import autocontour
from .frames import frame_pdf
from .references import optics
from .errors import AppError, bad_input
from .imaging import HEIC_SUPPORTED, encode, resize_max
from .routers import auth
from .storage import Store, sanitize_filename, user_group

logger = logging.getLogger(__name__)
store = Store(config.DATA_DIR)
auth.set_store(store)

# Документация под /api/: на сервере наружу открыт только этот путь
app = FastAPI(
    title="МераКадр API",
    docs_url=None if config.OFFLINE else "/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    version=service.VERSION,
    description=(
        "Измерение площади объектов по фото с квадратным эталоном и приведение фото к общему масштабу.\n\n"
        "**Все координаты — в пикселях исходного фото** (ширина и высота есть в ответе `/api/images`), "
        "а не в пикселях экрана. Учебный прототип, не медицинское изделие."
    ),
)
if not config.OFFLINE:
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
                   expose_headers=["Content-Disposition", "X-Preview-Scale"])
app.include_router(auth.router)


# ---------------------------------------------------------------- ошибки

@app.exception_handler(AppError)
async def _app_error(_: Request, exc: AppError):
    return JSONResponse(status_code=exc.status, content={"detail": exc.to_dict()})


@app.exception_handler(RequestValidationError)
async def _validation_error(_: Request, exc: RequestValidationError):
    parts = []
    for e in exc.errors():
        loc = ".".join(str(x) for x in e.get("loc", []) if x != "body")
        parts.append(f"{loc}: {e.get('msg')}")
    return JSONResponse(status_code=422, content={"detail": {
        "code": "VALIDATION_ERROR", "message": "Неверные данные запроса — " + "; ".join(parts), "errors": [{k: err[k] for k in ("loc", "msg", "type")} for err in exc.errors()]}},
    )


@app.exception_handler(Exception)
async def _unexpected(_: Request, exc: Exception):  # pragma: no cover
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(status_code=500, content={"detail": {"code": "INTERNAL_ERROR", "message": "Внутренняя ошибка сервера"}})


# ---------------------------------------------------------------- модели запросов

Point = list[float]


Reference = Literal["square", "smart", "frame", "grid", "ruler", "scale_bar"]


class DetectRequest(BaseModel):
    reference: Reference = "square"
    pitch_mm: Optional[float] = Field(None, ge=.5, le=100)
    polarity: Literal["dark", "light", "color", "any"] = Field(
        "any", description="Эталон тёмный на светлом (dark), светлый на тёмном (light), цветной (color) или любой контрастный (any)")
    marker_size_mm: Optional[float] = Field(None, gt=0, description="Сторона эталона, мм (по умолчанию 10)")
    auto_calibrate: bool = Field(True, description="Сразу откалибровать по лучшему найденному квадрату")
    perspective: Literal["auto", "on", "off"] = "auto"


class Optics(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    px_per_mm: float = Field(ge=.01, le=1e10)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class CalibrationRequest(BaseModel):
    preset: Optional[Optics] = None
    corners: Optional[list[Point]] = Field(None, description="4 угла эталона [[x,y]×4] в пикселях фото, в любом порядке")
    candidate_index: Optional[int] = Field(None, ge=0, description="Или номер кандидата из результата /detect")
    marker_size_mm: Optional[float] = Field(None, gt=0, description="Сторона эталона, мм")
    perspective: Optional[Literal["auto", "on", "off"]] = Field(None, description="Исправление наклона: auto / on / off")
    segment: Optional[list[Point]] = Field(None, description="Или 2 конца отрезка известной длины [[x,y],[x,y]] — например, по линейке")
    segment_mm: Optional[float] = Field(None, gt=0, description="Длина этого отрезка, мм")


class MeasurementRequest(BaseModel):
    holes: list[list[Point]] = Field(default_factory=list, max_length=100)
    origin: Literal["manual", "click", "corrected"] = "manual"
    provenance: Optional[dict] = None
    shape: Literal["polygon", "circle", "ellipse"] = "polygon"
    points: Optional[list[Point]] = Field(None, description="polygon: ≥3 точки; circle: [центр, точка на краю] или 3 точки на окружности")
    ellipse: Optional[dict] = Field(None, description="ellipse: {cx, cy, rx, ry, angle_deg}")
    label: Optional[str] = Field(None, max_length=200)
    save: bool = Field(True, description="false — только посчитать (предпросмотр), не сохранять")


class MeasurementPatch(BaseModel):
    holes: Optional[list[list[Point]]] = Field(None, max_length=100)
    shape: Optional[Literal["polygon", "circle", "ellipse"]] = None
    points: Optional[list[Point]] = None
    ellipse: Optional[dict] = None
    label: Optional[str] = Field(None, max_length=200)


class ImagePatch(BaseModel):
    group: Optional[str] = Field(None, max_length=100, description="Серия/эксперимент; пустая строка — убрать")
    note: Optional[str] = Field(None, max_length=1000)
    filename: Optional[str] = Field(None, max_length=255)
    subject: Optional[str] = Field(None, max_length=120, description="Животное / ID серии")
    day: Optional[float] = Field(None, ge=0, le=3650, description="Сутки наблюдения")
    clear_day: bool = False


class FoldersRequest(BaseModel):
    group: str = Field(..., min_length=1, max_length=100)
    paths: list[str] = Field(..., max_length=10000)


class CompareRequest(BaseModel):
    image_ids: Optional[list[str]] = Field(None, description="Какие фото сравнить (или group)")
    group: Optional[str] = None
    px_per_mm: Optional[float] = Field(None, gt=0, description="Общий масштаб; по умолчанию — наименьший из выбранных")
    mode: Literal["scale", "rectify"] = Field("scale", description="scale — только масштаб; rectify — ещё и выпрямить наклон")
    grid: bool = True
    annotate: bool = True


class AutocontourRequest(BaseModel):
    point: Point = Field(..., description="Точка внутри объекта [x, y]")
    tolerance: float = Field(25, ge=1, le=100, description="Чувствительность к цвету (больше — захватывает больше)")
    union: Optional[list[list[Point]]] = Field(None, max_length=50, description="Уже выделенные области: новая заливка объединится с ними")


def _ids(s: Optional[str]) -> Optional[list[str]]:
    if not s:
        return None
    return [x.strip() for x in s.split(",") if x.strip()]


def _require_image(image_id: str, request: Request) -> dict:
    meta = store.get(image_id)
    auth.check_image_access(meta, auth.current_user(request))
    return meta


def _scope(request: Request, group: Optional[str] = None) -> tuple[Optional[str], Optional[str], bool]:
    """Возвращает (эффективная группа, owner_id, public_only) с проверкой доступа."""
    user = auth.current_user(request)
    auth.check_group_access(group, user)
    if user:
        return user_group(user["id"]), user["id"], False
    return group or None, None, True


def _check_ids_access(ids: Optional[list[str]], request: Request) -> None:
    if not ids:
        return
    user = auth.current_user(request)
    for image_id in ids:
        auth.check_image_access(store.get(image_id), user)


# ---------------------------------------------------------------- служебное

@app.get("/api/health", tags=["Служебное"])
def health():
    return {"status": "ok", "version": service.VERSION, "images": len(store.list()), "heic_supported": HEIC_SUPPORTED,
            "default_marker_mm": config.DEFAULT_MARKER_MM, "offline": config.OFFLINE, "max_upload_mb": config.MAX_UPLOAD_MB}


# ---------------------------------------------------------------- фото

@app.post("/api/images", tags=["Фото"], summary="Загрузить одно или несколько фото")
async def upload_images(
    request: Request,
    files: list[UploadFile] = File(..., description="Фото (можно несколько)"),
    detect: bool = Form(True, description="Сразу искать эталон и калибровать"),
    reference: Reference = Form("square"),
    marker_size_mm: Optional[float] = Form(None, gt=0),
    group: Optional[str] = Form(None),
    folder_path: str = Form("", description="Относительный путь папки внутри библиотеки"),
):
    eff_group, owner_id, _ = _scope(request, group)
    results, errors = [], []
    def _ingest_one(filename: str, data: bytes) -> dict:
        meta, _ = store.add_image(filename, data, group=eff_group, folder_path=folder_path, owner_id=owner_id)
        if detect:
            try:
                meta = service.run_detection(store, meta["id"], marker_size_mm=marker_size_mm, reference=reference)
            except AppError as exc:
                if exc.code != "REFERENCE_NOT_FOUND":
                    store.delete(meta["id"])
                    raise
                meta = store.update(meta["id"], detection=dict(found=False, candidates=[], best=None,
                                                               warnings=[exc.to_dict()]))
        return service.image_view(meta)

    for f in files:
        t0 = time.perf_counter()
        try:
            # Читаем не больше лимита + 1 байт, чтобы крупный файл не занимал всю память сервера
            max_bytes = int(config.upload_limit(f.filename or "") * 1024**2)
            data = await f.read(max_bytes + 1)
            # Выносим декодирование и OpenCV-поиск эталона в пул потоков, чтобы не блокировать event loop
            v = await asyncio.to_thread(_ingest_one, f.filename or "photo.jpg", data)
            v["processing_ms"] = round((time.perf_counter() - t0) * 1000, 1)
            results.append(v)
        except AppError as e:
            errors.append({"filename": f.filename, "status": e.status, **e.to_dict()})
    if not results and errors:
        return JSONResponse(status_code=errors[0]["status"],
                            content={"detail": {"code": "UPLOAD_FAILED", "message": errors[0]["message"], "errors": errors}})
    return {"images": results, "errors": errors}


@app.get("/api/images", tags=["Фото"], summary="Список фото")
def list_images(request: Request, group: Optional[str] = None, with_measurements: bool = True):
    eff_group, owner_id, public_only = _scope(request, group)
    return {"images": [service.image_view(m, with_measurements) for m in store.list(eff_group, owner_id=owner_id, public_only=public_only)]}


@app.get("/api/folders", tags=["Фото"], summary="Папки библиотеки, включая пустые")
def list_folders(request: Request, group: str = Query(..., min_length=1, max_length=100)):
    eff_group, _, _ = _scope(request, group)
    return {"folders": store.list_folders(eff_group or group)}


@app.post("/api/folders", tags=["Фото"], summary="Сохранить структуру импортируемой папки")
def add_folders(request: Request, body: FoldersRequest):
    eff_group, _, _ = _scope(request, body.group)
    return {"folders": store.add_folders(eff_group or body.group, body.paths)}


@app.delete("/api/folders", tags=["Фото"], summary="Удалить папку библиотеки вместе с подпапками и снимками")
def delete_folder(request: Request,
                  group: str = Query(..., min_length=1, max_length=100),
                  path: str = Query(..., min_length=1, max_length=4096)):
    eff_group, _, _ = _scope(request, group)
    return {"deleted_images": store.delete_folder(eff_group or group, path)}


@app.get("/api/groups", tags=["Фото"], summary="Список групп (серий)")
def list_groups(request: Request):
    _, owner_id, public_only = _scope(request)
    groups: dict[str, int] = {}
    for m in store.list(owner_id=owner_id, public_only=public_only):
        if m.get("group"):
            groups[m["group"]] = groups.get(m["group"], 0) + 1
    return {"groups": [{"name": k, "count": v} for k, v in sorted(groups.items())]}


@app.get("/api/images/{image_id}", tags=["Фото"])
def get_image(image_id: str, request: Request):
    return service.image_view(_require_image(image_id, request))


@app.patch("/api/images/{image_id}", tags=["Фото"], summary="Изменить группу, заметку или имя")
def patch_image(image_id: str, body: ImagePatch, request: Request):
    _require_image(image_id, request)
    user = auth.current_user(request)
    fields = {}
    if body.group is not None:
        clean_group = body.group.strip() or None
        auth.check_group_access(clean_group, user)
        fields["group"] = user_group(user["id"]) if user else clean_group
    if body.note is not None:
        fields["note"] = body.note
    if body.filename is not None:
        clean = sanitize_filename(body.filename, default="")
        if not clean:
            raise bad_input("BAD_FILENAME", "Укажите корректное имя файла")
        fields["filename"] = clean
    if body.subject is not None:
        fields["subject"] = body.subject.strip() or None
    if body.clear_day:
        fields["day"] = None
    elif body.day is not None:
        fields["day"] = float(body.day)
    meta = store.update(image_id, **fields)
    return service.image_view(meta)


@app.delete("/api/images/{image_id}", tags=["Фото"])
def delete_image(image_id: str, request: Request):
    _require_image(image_id, request)
    store.delete(image_id)
    return {"deleted": image_id}


@app.get("/api/images/{image_id}/file", tags=["Фото"], summary="Фото (повёрнутое по EXIF) — в его пикселях все координаты")
def image_file(image_id: str, request: Request):
    _require_image(image_id, request)
    p = store.work_path(image_id)
    return FileResponse(p, media_type="image/png" if p.suffix == ".png" else "image/jpeg")


@app.get("/api/images/{image_id}/original", tags=["Фото"], summary="Исходный файл без изменений")
def image_original(image_id: str, request: Request):
    meta = _require_image(image_id, request)
    return FileResponse(store.original_path(image_id), filename=meta["filename"])


@app.get("/api/images/{image_id}/preview", tags=["Фото"], summary="Уменьшенная копия для галереи")
def image_preview(image_id: str, request: Request, max_side: int = Query(800, ge=64, le=4000)):
    _require_image(image_id, request)
    small, s = resize_max(store.load_bgr(image_id), max_side)
    return Response(encode(small, "jpg", 85), media_type="image/jpeg", headers={"X-Preview-Scale": f"{s:.6f}"})


# ---------------------------------------------------------------- эталон

@app.get("/api/frame.pdf", tags=["Эталон"])
def print_frame(paper: Literal["A6", "A5", "A4", "A3", "Letter"] = "A4", grid: bool = True):
    return Response(frame_pdf(paper, grid), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="MeraKadr-{paper}.pdf"'})


@app.post("/api/images/{image_id}/detect", tags=["Эталон"], summary="Найти эталон автоматически")
def detect(image_id: str, request: Request, body: DetectRequest = DetectRequest()):
    _require_image(image_id, request)
    meta = service.run_detection(store, image_id, body.polarity, body.marker_size_mm, body.auto_calibrate, body.perspective, body.reference, body.pitch_mm)
    return service.image_view(meta)


@app.put("/api/images/{image_id}/calibration", tags=["Эталон"],
         summary="Задать эталон: 4 угла квадрата, отрезок известной длины, выбрать кандидата или поменять сторону эталона")
def put_calibration(image_id: str, body: CalibrationRequest, request: Request):
    meta = _require_image(image_id, request)
    if body.preset:
        p = body.preset
        cal = optics(meta, p.name, p.px_per_mm, p.width, p.height)
        from .storage import now_iso
        cal["updated_at"] = now_iso()
        store.clear_cache(image_id)
        return service.image_view(store.update(image_id, calibration=cal, review=None))
    meta = service.set_calibration(store, image_id, body.corners, body.candidate_index, body.marker_size_mm, body.perspective,
                                   body.segment, body.segment_mm)
    return service.image_view(meta)


@app.get("/api/images/{image_id}/calibration", tags=["Эталон"])
def get_calibration(image_id: str, request: Request):
    return {"calibration": _require_image(image_id, request).get("calibration")}


@app.delete("/api/images/{image_id}/calibration", tags=["Эталон"])
def delete_calibration(image_id: str, request: Request):
    _require_image(image_id, request)
    return service.image_view(service.reset_calibration(store, image_id))


# ---------------------------------------------------------------- измерения

@app.post("/api/images/{image_id}/measurements", tags=["Измерения"], summary="Измерить площадь обводки (и сохранить)")
def add_measurement(image_id: str, body: MeasurementRequest, request: Request):
    _require_image(image_id, request)
    return service.add_measurement(store, image_id, body.shape, body.points, body.ellipse, body.label, body.save, body.holes, body.origin, provenance=body.provenance)


@app.get("/api/images/{image_id}/measurements", tags=["Измерения"])
def list_measurements(image_id: str, request: Request):
    return {"measurements": service.image_view(_require_image(image_id, request))["measurements"]}


@app.patch("/api/images/{image_id}/measurements/{mid}", tags=["Измерения"], summary="Поправить точки или подпись")
def patch_measurement(image_id: str, mid: str, body: MeasurementPatch, request: Request):
    _require_image(image_id, request)
    return service.update_measurement(store, image_id, mid, shape=body.shape, points=body.points,
                                      ellipse=body.ellipse, label=body.label, holes=body.holes)


@app.delete("/api/images/{image_id}/measurements/{mid}", tags=["Измерения"])
def delete_measurement(image_id: str, mid: str, request: Request):
    _require_image(image_id, request)
    service.delete_measurement(store, image_id, mid)
    return {"deleted": mid}


@app.post("/api/images/{image_id}/autocontour", tags=["Измерения"], summary="Волшебная палочка (бета): обвести объект по клику")
def auto_contour(image_id: str, body: AutocontourRequest, request: Request):
    meta = _require_image(image_id, request)
    res = autocontour(store.load_bgr(image_id), body.point, body.tolerance, union=body.union)
    if meta.get("calibration"):
        try:
            prev = service.add_measurement(store, image_id, "polygon", res["points_px"], save=False)
            res["preview"] = {k: prev.get(k) for k in ("area_mm2", "area_cm2", "perimeter_mm", "uncertainty_pct", "method")}
        except AppError:
            res["preview"] = None
    return res


# ---------------------------------------------------------------- масштаб

@app.get("/api/images/{image_id}/standardized", tags=["Общий масштаб"], summary="Фото в заданном масштабе (картинка)")
def standardized(
    image_id: str,
    request: Request,
    px_per_mm: Optional[float] = Query(None, gt=0, description="Пикселей на мм; по умолчанию — как у фото"),
    mode: Literal["scale", "rectify"] = "scale",
    grid: bool = False,
    annotate: bool = False,
    format: Literal["jpg", "png"] = "jpg",
):
    _require_image(image_id, request)
    data, info = service.standardized_image(store, image_id, px_per_mm, mode, grid, annotate, format)
    return Response(data, media_type="image/png" if format == "png" else "image/jpeg",
                    headers={"X-Px-Per-Mm": str(info["px_per_mm"])})


@app.post("/api/compare", tags=["Общий масштаб"], summary="Привести выбранные фото к одному масштабу")
def compare(body: CompareRequest, request: Request):
    _check_ids_access(body.image_ids, request)
    eff_group, owner_id, public_only = _scope(request, body.group)
    return service.compare(store, body.image_ids, eff_group, body.px_per_mm, body.mode, body.grid, body.annotate,
                           owner_id=owner_id, public_only=public_only)


# ---------------------------------------------------------------- экспорт

@app.get("/api/export.csv", tags=["Экспорт"], summary="Таблица измерений CSV (для Excel)")
def export_csv(request: Request,
               image_ids: Optional[str] = Query(None, description="id через запятую; пусто — все"),
               group: Optional[str] = None,
               sep: Literal[";", ",", "tab"] = ";",
               extended: bool = False,
               decimal: Literal[",", "."] = ",",
               tz: Optional[int] = Query(None, ge=-840, le=840, description="Часовой пояс для даты: минуты от UTC (Москва — 180)")):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    rows = service.export_rows(store, parsed_ids, eff_group, owner_id=owner_id, public_only=public_only)
    data = service.to_csv(rows, "\t" if sep == "tab" else sep, decimal, tz, extended)
    return Response(data, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="measurements.csv"'})


@app.get("/api/export/files", tags=["Экспорт"], summary="Фото в общем масштабе с контурами и подписью (JPG или ZIP)")
def export_files(request: Request,
                 image_ids: Optional[str] = Query(None, description="id через запятую; пусто — все"),
                 group: Optional[str] = None,
                 tz: Optional[int] = Query(None, ge=-840, le=840, description="Часовой пояс для даты: минуты от UTC (Москва — 180)")):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    data, media = service.export_files(store, parsed_ids, eff_group, tz, owner_id=owner_id, public_only=public_only)
    name = "photo.jpg" if media == "image/jpeg" else "photos.zip"
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@app.get("/api/export.zip", tags=["Экспорт"], summary="Архив: CSV + отчёт JSON + фото в общем масштабе")
def export_zip(request: Request,
               image_ids: Optional[str] = Query(None), group: Optional[str] = None,
               px_per_mm: Optional[float] = Query(None, gt=0), mode: Literal["scale", "rectify"] = "scale"):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    data = service.export_zip(store, parsed_ids, eff_group, px_per_mm, mode, owner_id=owner_id, public_only=public_only)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="onescale_report.zip"'})


@app.get("/api/series", tags=["Серия"], summary="Динамика по животным/сериям, аудит калибровки и сводка валидации")
def get_series(request: Request,
               image_ids: Optional[str] = Query(None),
               group: Optional[str] = None):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    return preclinical.series_report(store, parsed_ids, eff_group, owner_id=owner_id, public_only=public_only)


@app.get("/api/export.xlsx", tags=["Экспорт"], summary="Отчёт Excel (.xlsx): динамика серий, график, аудит валидации и морфометрия")
def export_xlsx(request: Request,
                image_ids: Optional[str] = Query(None),
                group: Optional[str] = None,
                tz: Optional[int] = Query(None, ge=-840, le=840)):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    data = preclinical.export_xlsx(store, parsed_ids, eff_group, tz, owner_id=owner_id, public_only=public_only)
    return Response(
        data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="merakadr_report.xlsx"'},
    )


@app.get("/api/validation/report.json", tags=["Серия"], summary="JSON-снимок текущей разметки для слепого сравнения операторов")
def validation_report_json(request: Request,
                           image_ids: Optional[str] = Query(None),
                           group: Optional[str] = None):
    parsed_ids = _ids(image_ids)
    _check_ids_access(parsed_ids, request)
    eff_group, owner_id, public_only = _scope(request, group)
    metas = service._select(store, parsed_ids, eff_group, owner_id=owner_id, public_only=public_only)
    return {
        "generated_at": preclinical.now_iso(),
        "software": f"MeraKadr backend {service.VERSION}",
        "images": [service.image_view(m) for m in metas],
    }


class ValidationCompareRequest(BaseModel):
    report_a: Optional[dict | list] = None
    report_b: dict | list
    image_ids: Optional[list[str]] = None
    group: Optional[str] = None


@app.post("/api/validation/compare", tags=["Серия"], summary="Сравнить две независимые разметки (ICC(2,1), Блэнд–Альтман, Dice)")
def validation_compare(body: ValidationCompareRequest, request: Request):
    if body.report_a is not None:
        rep_a = body.report_a
    else:
        _check_ids_access(body.image_ids, request)
        eff_group, owner_id, public_only = _scope(request, body.group)
        metas = service._select(store, body.image_ids, eff_group, owner_id=owner_id, public_only=public_only)
        rep_a = {"images": [service.image_view(m) for m in metas]}
    return preclinical.compare_operators(rep_a, body.report_b)


class RefineRequest(BaseModel):
    point: Point = Field(min_length=2, max_length=2)
    mode: Literal["new", "add", "subtract"] = "new"
    strategy: Literal["auto", "color", "boundary"] = "auto"
    current: Optional[list[Point]] = Field(None, max_length=20000)
    holes: list[list[Point]] = Field(default_factory=list, max_length=100)
    box: Optional[list[Point]] = Field(None, min_length=2, max_length=2)
    tolerance: float = Field(25, ge=1, le=100)
    detect_holes: bool = True


@app.post("/api/images/{image_id}/refine", tags=["Измерения"])
def refine(image_id: str, body: RefineRequest, request: Request):
    return segmentation.refine(store, _require_image(image_id, request), **body.model_dump())


class BatchRequest(BaseModel):
    examples: list[str] = Field(default_factory=list, max_length=3)
    targets: list[str] = Field(min_length=1, max_length=1000)
    preset: Optional[Optics] = None


def _owner(request):
    return (auth.current_user(request) or {}).get("id")


@app.post("/api/batches", tags=["Серия"], status_code=202)
def start_batch(request: Request, body: BatchRequest):
    ids = body.examples + body.targets
    _check_ids_access(ids, request)
    if len({store.get(i).get("group") for i in ids}) > 1:
        raise bad_input("DIFFERENT_GROUPS", "Выберите кадры одной библиотеки")
    return batches.submit(store, body.targets, body.examples, body.preset, _owner(request))


@app.get("/api/batches/{key}", tags=["Серия"])
def batch_status(key: str, request: Request):
    return batches.status(key, _owner(request))


@app.delete("/api/batches/{key}", tags=["Серия"])
def cancel_batch(key: str, request: Request):
    return batches.status(key, _owner(request), cancel=True)


class Decision(BaseModel):
    status: Literal["approved", "pending", "rejected"]
    reason: str = Field("", max_length=500)


@app.put("/api/images/{image_id}/review", tags=["Серия"])
def review_image(image_id: str, body: Decision, request: Request):
    _require_image(image_id, request)
    return batches.review_image(store, image_id, body.status, body.reason)
