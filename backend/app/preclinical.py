"""Аналитика доклинических серий («Животное × Сутки»), аудит калибровки,
протокол валидации (сравнение двух операторов: ICC(2,1), Блэнд–Альтман, Dice)
и нативный экспорт Excel (.xlsx) с встроенным графиком динамики.
"""
from __future__ import annotations

import io
import math
import re
from datetime import datetime
from typing import Any

import numpy as np
from openpyxl import Workbook
from openpyxl.chart import LineChart, Reference as ExcelRef
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from shapely import Polygon, make_valid

from .errors import bad_input
from .storage import Store, now_iso

DAY_PATTERNS = (
    re.compile(r"(?:^|[\s_\-–(])(\d+(?:[.,]\d+)?)\s*(?:сут(?:ки|ок|\.)?|дн(?:я|ей|\.)?|day(?:s)?)\b", re.IGNORECASE),
    re.compile(r"(?:^|[\s_\-–(])[Dd](\d{1,3})(?:$|[\s_\-–).])"),
)

REF_LABELS = {
    "ruler": "Линейка",
    "frame": "Печатная рамка",
    "grid": "Миллиметровка",
    "scale_bar": "Масштабная плашка",
    "square": "Квадратный эталон",
    "segment": "Отрезок вручную",
    "preset": "Глобальный пресет",
}


def _parse_iso_naive(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
        return dt.replace(tzinfo=None)
    except ValueError:
        return None


def _parse_day_from_name(filename: str) -> float | None:
    stem = filename.rsplit(".", 1)[0]
    for pat in DAY_PATTERNS:
        m = pat.search(stem)
        if m:
            try:
                val = float(m.group(1).replace(",", "."))
                if 0 <= val <= 3650:
                    return val
            except ValueError:
                pass
    return None


def infer_subject(meta: dict) -> str:
    explicit = (meta.get("subject") or "").strip()
    if explicit:
        return explicit
    folder = (meta.get("folder_path") or "").strip()
    if folder:
        return folder
    return "Без серии"


def calibration_source(cal: dict | None) -> str:
    if not cal:
        return "none"
    if cal.get("reference"):
        return str(cal["reference"])
    if cal.get("kind") == "segment":
        return "segment"
    return "square"


def _meta_area_and_audit(meta: dict) -> dict[str, Any]:
    from .service import measurement_view

    views = [measurement_view(meta, r) for r in meta.get("measurements", [])]
    areas = [v["area_mm2"] for v in views if v.get("area_mm2") is not None]
    perims = [v["perimeter_mm"] for v in views if v.get("perimeter_mm") is not None]
    init_areas = [v["initial_area_mm2"] for v in views if v.get("initial_area_mm2") is not None]
    deltas = [v["operator_delta_pct"] for v in views if v.get("operator_delta_pct") is not None]
    dices = [v["operator_dice"] for v in views if v.get("operator_dice") is not None]
    provs = [r.get("provenance") or {} for r in meta.get("measurements", [])]
    confs = [p["confidence"] for p in provs if p.get("confidence") is not None]
    algos = [p["algorithm"] for p in provs if p.get("algorithm")]
    origins = [r.get("origin") or "manual" for r in meta.get("measurements", [])]
    warns = [w["message"] for w in ((meta.get("calibration") or {}).get("warnings") or [])]
    for v in views:
        warns.extend(w["message"] for w in (v.get("warnings") or []))
    return {
        "views": views,
        "area_mm2": round(float(sum(areas)), 3) if areas else None,
        "perimeter_mm": round(float(sum(perims)), 3) if perims else None,
        "initial_area_mm2": round(float(sum(init_areas)), 3) if len(init_areas) == len(areas) and init_areas else None,
        "operator_delta_pct": round(float(deltas[0]), 2) if len(deltas) == 1 else (
            round(float((sum(areas) - sum(init_areas)) / sum(init_areas) * 100.0), 2)
            if init_areas and sum(init_areas) > 0 and areas else None
        ),
        "operator_dice": round(float(np.median(dices)), 4) if dices else None,
        "confidence": round(float(min(confs)), 3) if confs else None,
        "algorithm": algos[0] if algos else "",
        "origin": origins[0] if len(set(origins)) == 1 else ("mixed" if origins else "none"),
        "warnings": list(dict.fromkeys(warns)),
    }


def series_report(store: Store, image_ids: list[str] | None = None, group: str | None = None,
                  owner_id: str | None = None, public_only: bool = False) -> dict[str, Any]:
    from .service import _select

    metas = _select(store, image_ids, group, owner_id=owner_id, public_only=public_only)
    grouped: dict[str, list[dict]] = {}
    for m in metas:
        grouped.setdefault(infer_subject(m), []).append(m)

    series_list = []
    calibration_alerts = []
    for subject in sorted(grouped):
        items = grouped[subject]
        parsed_dates = [_parse_iso_naive(m.get("captured_at")) for m in items]
        valid_dates = [d for d in parsed_dates if d is not None]
        min_dt = min(valid_dates) if valid_dates else None

        entries = []
        for m, dt in zip(items, parsed_dates):
            day = m.get("day")
            day_source = "manual"
            if day is None:
                from_name = _parse_day_from_name(m["filename"])
                if from_name is not None:
                    day = from_name
                    day_source = "filename"
                elif dt is not None and min_dt is not None:
                    day = round((dt - min_dt).total_seconds() / 86400.0, 1)
                    day_source = "exif"
                else:
                    day_source = "none"
            cal = m.get("calibration")
            src = calibration_source(cal)
            audit = _meta_area_and_audit(m)
            entries.append({
                "image_id": m["id"],
                "filename": m["filename"],
                "subject": subject,
                "day": day,
                "day_source": day_source,
                "captured_at": m.get("captured_at"),
                "calibration_source": src,
                "calibration_label": REF_LABELS.get(src, "Нет"),
                "px_per_mm": round(float(cal["px_per_mm"]), 4) if cal else None,
                "area_mm2": audit["area_mm2"],
                "perimeter_mm": audit["perimeter_mm"],
                "initial_area_mm2": audit["initial_area_mm2"],
                "operator_delta_pct": audit["operator_delta_pct"],
                "operator_dice": audit["operator_dice"],
                "confidence": audit["confidence"],
                "algorithm": audit["algorithm"],
                "origin": audit["origin"],
                "review_status": (m.get("review") or {}).get("status", ""),
                "warnings": audit["warnings"],
            })

        entries.sort(key=lambda e: (e["day"] is None, e["day"] if e["day"] is not None else 0.0, e["captured_at"] or "", e["filename"]))

        # Считаем % от базы (первого кадра серии с измеренной площадью) и изменение к предыдущему кадру.
        baseline = next((e["area_mm2"] for e in entries if e["area_mm2"] and e["area_mm2"] > 0), None)
        prev_area = None
        for e in entries:
            a = e["area_mm2"]
            if a is not None and baseline:
                e["pct_of_baseline"] = round(a / baseline * 100.0, 2)
                e["change_from_baseline_pct"] = round((a - baseline) / baseline * 100.0, 2)
            else:
                e["pct_of_baseline"] = None
                e["change_from_baseline_pct"] = None
            if a is not None and prev_area and prev_area > 0:
                e["change_from_prev_pct"] = round((a - prev_area) / prev_area * 100.0, 2)
            else:
                e["change_from_prev_pct"] = None
            if a is not None and a > 0:
                prev_area = a

        # Аудит калибровки серии: защита от ошибки Global Calibration (ImageJ (G)).
        ppms = [e["px_per_mm"] for e in entries if e["px_per_mm"]]
        has_preset = any(e["calibration_source"] == "preset" for e in entries)
        has_per_frame = any(e["calibration_source"] not in ("preset", "none") for e in entries)
        ratio = (max(ppms) / min(ppms)) if len(ppms) >= 2 and min(ppms) > 0 else 1.0
        if has_preset and has_per_frame:
            calibration_alerts.append({
                "subject": subject,
                "code": "MIXED_CALIBRATION",
                "message": f"В серии «{subject}» смешаны глобальный пресет и покадровая калибровка — проверьте масштаб снимков без линейки.",
            })
        elif has_preset and len(entries) >= 2:
            calibration_alerts.append({
                "subject": subject,
                "code": "GLOBAL_PRESET_SERIES",
                "message": f"В серии «{subject}» используется общий пресет масштаба: если камера меняла высоту между визитами, площади будут искажены.",
            })
        if ratio > 1.25 and has_preset:
            calibration_alerts.append({
                "subject": subject,
                "code": "SCALE_DRIFT_WITH_PRESET",
                "message": f"В серии «{subject}» масштаб различается в {ratio:.2f}× между кадрами — не применяйте глобальный масштаб ко всей серии.",
            })

        series_list.append({
            "subject": subject,
            "count": len(entries),
            "baseline_mm2": baseline,
            "scale_ratio": round(ratio, 3),
            "items": entries,
        })

    return {
        "generated_at": now_iso(),
        "series": series_list,
        "calibration_alerts": calibration_alerts,
        "validation": validation_summary(metas),
    }


def validation_summary(metas: list[dict]) -> dict[str, Any]:
    total = len(metas)
    calibrated = 0
    per_frame_cal = 0
    preset_cal = 0
    measured = 0
    approved = 0
    rejected = 0
    auto_count = 0
    accepted_unchanged = 0
    abs_deltas = []
    dices = []
    for m in metas:
        cal = m.get("calibration")
        if cal:
            calibrated += 1
            if cal.get("reference") == "preset":
                preset_cal += 1
            else:
                per_frame_cal += 1
        if m.get("measurements"):
            measured += 1
        st = (m.get("review") or {}).get("status")
        if st == "approved":
            approved += 1
        elif st == "rejected":
            rejected += 1
        audit = _meta_area_and_audit(m)
        if audit["initial_area_mm2"] is not None or audit["origin"] in ("click", "series"):
            auto_count += 1
            if audit["operator_delta_pct"] is not None:
                ad = abs(audit["operator_delta_pct"])
                abs_deltas.append(ad)
                if ad < 0.5:
                    accepted_unchanged += 1
            if audit["operator_dice"] is not None:
                dices.append(audit["operator_dice"])

    return {
        "total_images": total,
        "calibrated_images": calibrated,
        "per_frame_calibrated": per_frame_cal,
        "preset_calibrated": preset_cal,
        "per_frame_pct": round(per_frame_cal / calibrated * 100.0, 1) if calibrated else 0.0,
        "measured_images": measured,
        "approved_images": approved,
        "rejected_images": rejected,
        "auto_measured_images": auto_count,
        "accepted_unchanged": accepted_unchanged,
        "accepted_unchanged_pct": round(accepted_unchanged / len(abs_deltas) * 100.0, 1) if abs_deltas else None,
        "median_operator_delta_pct": round(float(np.median(abs_deltas)), 2) if abs_deltas else None,
        "p90_operator_delta_pct": round(float(np.percentile(abs_deltas, 90)), 2) if abs_deltas else None,
        "median_operator_dice": round(float(np.median(dices)), 4) if dices else None,
    }


def _extract_entries(report: Any) -> dict[str, dict[str, Any]]:
    """Приводит report.json (из export.zip) или упрощённый список записей к словарю по filename."""
    out: dict[str, dict[str, Any]] = {}
    if isinstance(report, dict) and isinstance(report.get("images"), list):
        items = report["images"]
    elif isinstance(report, dict) and isinstance(report.get("items"), list):
        items = report["items"]
    elif isinstance(report, list):
        items = report
    else:
        raise bad_input("BAD_REPORT", "Ожидается JSON-отчёт с массивом images или items")

    for it in items:
        if not isinstance(it, dict):
            continue
        name = str(it.get("filename") or it.get("image_filename") or "").strip()
        if not name:
            continue
        polys = []
        if isinstance(it.get("measurements"), list) and it["measurements"]:
            areas = [m.get("area_mm2") for m in it["measurements"] if m.get("area_mm2") is not None]
            area = float(sum(areas)) if areas else None
            for m in it["measurements"]:
                pts = m.get("points")
                if isinstance(pts, list) and len(pts) >= 3:
                    polys.append(pts)
        else:
            raw_area = it.get("area_mm2")
            area = float(raw_area) if raw_area is not None else None
            if isinstance(it.get("points"), list) and len(it["points"]) >= 3:
                polys.append(it["points"])
        if area is None:
            continue
        out[name] = {"filename": name, "area_mm2": area, "polys": polys}
    return out


def _poly_union_dice(polys_a: list, polys_b: list) -> float | None:
    if not polys_a or not polys_b:
        return None
    try:
        from shapely.ops import unary_union

        ga = unary_union([make_valid(Polygon(p)) for p in polys_a if len(p) >= 3])
        gb = unary_union([make_valid(Polygon(p)) for p in polys_b if len(p) >= 3])
        denom = float(ga.area + gb.area)
        if denom <= 0:
            return None
        return float(2.0 * ga.intersection(gb).area / denom)
    except Exception:
        return None


def _icc_2_1(a: np.ndarray, b: np.ndarray) -> float | None:
    """ICC(2,1) — абсолютное согласие двух оценщиков (двухфакторная случайная модель, одиночное измерение)."""
    n = len(a)
    if n < 2:
        return None
    mat = np.column_stack([a, b]).astype(np.float64)
    k = 2
    grand = mat.mean()
    row_means = mat.mean(axis=1)
    col_means = mat.mean(axis=0)
    ssr = k * float(np.sum((row_means - grand) ** 2))
    ssc = n * float(np.sum((col_means - grand) ** 2))
    sse = float(np.sum((mat - row_means[:, None] - col_means[None, :] + grand) ** 2))
    msr = ssr / (n - 1)
    msc = ssc / (k - 1)
    mse = sse / max(1, (n - 1) * (k - 1))
    denom = msr + (k - 1) * mse + (k / n) * (msc - mse)
    if abs(denom) < 1e-12:
        return 1.0 if mse < 1e-12 else 0.0
    return float(max(-1.0, min(1.0, (msr - mse) / denom)))


def compare_operators(report_a: Any, report_b: Any) -> dict[str, Any]:
    map_a = _extract_entries(report_a)
    map_b = _extract_entries(report_b)
    common = sorted(set(map_a) & set(map_b))
    if not common:
        raise bad_input("NO_COMMON_FILES", "Нет совпадающих имён файлов между двумя отчётами")

    rows = []
    diffs = []
    diffs_pct = []
    abs_diffs_pct = []
    dices = []
    vals_a, vals_b = [], []
    for name in common:
        aa = map_a[name]["area_mm2"]
        bb = map_b[name]["area_mm2"]
        diff = bb - aa
        mean_ab = 0.5 * (aa + bb)
        diff_pct = (diff / mean_ab * 100.0) if mean_ab > 0 else 0.0
        dice = _poly_union_dice(map_a[name]["polys"], map_b[name]["polys"])
        vals_a.append(aa)
        vals_b.append(bb)
        diffs.append(diff)
        diffs_pct.append(diff_pct)
        abs_diffs_pct.append(abs(diff_pct))
        if dice is not None:
            dices.append(dice)
        rows.append({
            "filename": name,
            "area_a_mm2": round(aa, 3),
            "area_b_mm2": round(bb, 3),
            "diff_mm2": round(diff, 3),
            "diff_pct": round(diff_pct, 2),
            "abs_diff_pct": round(abs(diff_pct), 2),
            "dice": round(dice, 4) if dice is not None else None,
        })

    arr_a = np.asarray(vals_a, dtype=np.float64)
    arr_b = np.asarray(vals_b, dtype=np.float64)
    arr_d = np.asarray(diffs, dtype=np.float64)
    bias = float(arr_d.mean())
    sd = float(arr_d.std(ddof=1)) if len(arr_d) >= 2 else 0.0
    icc = _icc_2_1(arr_a, arr_b)

    return {
        "n_matched": len(common),
        "only_in_a": sorted(set(map_a) - set(map_b)),
        "only_in_b": sorted(set(map_b) - set(map_a)),
        "median_abs_diff_pct": round(float(np.median(abs_diffs_pct)), 2),
        "p90_abs_diff_pct": round(float(np.percentile(abs_diffs_pct, 90)), 2),
        "mean_bias_mm2": round(bias, 3),
        "loa_low_mm2": round(bias - 1.96 * sd, 3),
        "loa_high_mm2": round(bias + 1.96 * sd, 3),
        "mean_bias_pct": round(float(np.mean(diffs_pct)), 2),
        "icc_2_1": round(icc, 4) if icc is not None else None,
        "median_dice": round(float(np.median(dices)), 4) if dices else None,
        "rows": rows,
    }


def _safe_cell(val: Any) -> Any:
    if isinstance(val, str) and val and val[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + val
    return val


def _style_header(ws, row_idx: int, num_cols: int) -> None:
    fill = PatternFill("solid", fgColor="1E2A5A")
    font = Font(bold=True, color="FFFFFF")
    for col in range(1, num_cols + 1):
        cell = ws.cell(row=row_idx, column=col)
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _auto_fit_columns(ws, max_width: int = 44) -> None:
    for col_cells in ws.columns:
        col_letter = get_column_letter(col_cells[0].column)
        width = 10
        for cell in col_cells:
            if cell.value is not None:
                width = max(width, min(max_width, len(str(cell.value)) + 3))
        ws.column_dimensions[col_letter].width = width


def export_xlsx(store: Store, image_ids: list[str] | None = None, group: str | None = None,
                tz_minutes: int | None = None, owner_id: str | None = None, public_only: bool = False) -> bytes:
    from .service import EXTRA_COLUMNS, CSV_COLUMNS, VERSION, _local_date, _select, export_rows

    metas = _select(store, image_ids, group, owner_id=owner_id, public_only=public_only)
    rep = series_report(store, [m["id"] for m in metas]) if metas else {"series": [], "validation": validation_summary([]), "calibration_alerts": [], "generated_at": now_iso()}
    rows_morph = export_rows(store, [m["id"] for m in metas]) if metas else []

    wb = Workbook()

    # --- Лист 1: Динамика серий ---
    ws1 = wb.active
    ws1.title = "Динамика серий"
    headers1 = [
        "Животное / серия", "Сутки", "Источник суток", "Дата съёмки (EXIF)", "Файл",
        "Площадь, мм²", "% от базы (D0)", "Δ к D0, %", "Δ к пред., %", "Периметр, мм",
        "Калибровка", "Масштаб, пикс/мм", "Статус проверки", "Замечания",
    ]
    ws1.append(headers1)
    _style_header(ws1, 1, len(headers1))
    ws1.freeze_panes = "A2"

    r_idx = 2
    for ser in rep["series"]:
        start_r = r_idx
        for it in ser["items"]:
            ws1.append([
                _safe_cell(it["subject"]),
                it["day"],
                {"manual": "вручную", "filename": "имя файла", "exif": "EXIF", "none": "—"}.get(it["day_source"], ""),
                _local_date(it["captured_at"], tz_minutes) if it["captured_at"] else "",
                _safe_cell(it["filename"]),
                it["area_mm2"],
                it["pct_of_baseline"],
                it["change_from_baseline_pct"],
                it["change_from_prev_pct"],
                it["perimeter_mm"],
                _safe_cell(it["calibration_label"]),
                it["px_per_mm"],
                {"approved": "Принят", "rejected": "Отклонён", "pending": "На проверке"}.get(it["review_status"], ""),
                _safe_cell("; ".join(it["warnings"])),
            ])
            ws1.cell(r_idx, 6).number_format = "0.0"
            ws1.cell(r_idx, 7).number_format = "0.0"
            ws1.cell(r_idx, 8).number_format = "+0.0;-0.0;0.0"
            ws1.cell(r_idx, 9).number_format = "+0.0;-0.0;0.0"
            ws1.cell(r_idx, 10).number_format = "0.0"
            ws1.cell(r_idx, 12).number_format = "0.00"
            r_idx += 1
        end_r = r_idx - 1
        # Встроенный график, если в серии >= 2 точек с площадью
        if end_r - start_r >= 1 and any(it["area_mm2"] is not None for it in ser["items"]):
            chart = LineChart()
            chart.title = f"Динамика: {ser['subject']}"
            chart.y_axis.title = "Площадь, мм²"
            chart.x_axis.title = "Визит / файл"
            data_ref = ExcelRef(ws1, min_col=6, min_row=1, max_row=end_r) if start_r == 2 else ExcelRef(ws1, min_col=6, min_row=start_r, max_row=end_r)
            if start_r == 2:
                chart.add_data(data_ref, titles_from_data=True)
            else:
                chart.add_data(data_ref, titles_from_data=False)
                chart.series[0].title = None
            cats = ExcelRef(ws1, min_col=5, min_row=start_r, max_row=end_r)
            chart.set_categories(cats)
            chart.legend = None
            chart.style = 10
            chart.height = 8.5
            chart.width = 16
            ws1.add_chart(chart, f"P{start_r}")

    _auto_fit_columns(ws1)

    # --- Лист 2: Валидация и аудит ---
    ws2 = wb.create_sheet("Валидация и аудит")
    val = rep["validation"]
    summary_rows = [
        ("Версия ПО", f"МераКадр {VERSION}"),
        ("Дата формирования", _local_date(rep["generated_at"], tz_minutes)),
        ("Всего кадров", val["total_images"]),
        ("Откалибровано кадров", val["calibrated_images"]),
        ("Покадровая калибровка, %", val["per_frame_pct"]),
        ("Глобальный пресет (кадров)", val["preset_calibrated"]),
        ("С измерениями", val["measured_images"]),
        ("Подтверждено оператором", val["approved_images"]),
        ("Отклонено", val["rejected_images"]),
        ("Автовыделено (с записью исходного контура)", val["auto_measured_images"]),
        ("Принято без правок (<0,5%), %", val["accepted_unchanged_pct"]),
        ("Медианная правка оператора, %", val["median_operator_delta_pct"]),
        ("P90 правки оператора, %", val["p90_operator_delta_pct"]),
        ("Медианный Dice авто/оператор", val["median_operator_dice"]),
    ]
    ws2.append(["Показатель валидации", "Значение"])
    _style_header(ws2, 1, 2)
    for k, v in summary_rows:
        ws2.append([k, _safe_cell(v) if v is not None else "—"])

    if rep["calibration_alerts"]:
        ws2.append([])
        ws2.append(["Предупреждения калибровки серий", "Описание"])
        _style_header(ws2, ws2.max_row, 2)
        for alert in rep["calibration_alerts"]:
            ws2.append([_safe_cell(alert["subject"]), _safe_cell(alert["message"])])

    table_start = ws2.max_row + 2
    headers2 = [
        "Файл", "Животное / серия", "Сутки", "Способ выделения", "Алгоритм",
        "Уверенность", "Авто-площадь, мм²", "Итоговая площадь, мм²", "Правка оператора, %",
        "Dice авто/оператор", "Калибровка", "Замечания",
    ]
    for col_i, title in enumerate(headers2, 1):
        ws2.cell(table_start, col_i, title)
    _style_header(ws2, table_start, len(headers2))
    rr = table_start + 1
    for ser in rep["series"]:
        for it in ser["items"]:
            ws2.cell(rr, 1, _safe_cell(it["filename"]))
            ws2.cell(rr, 2, _safe_cell(it["subject"]))
            ws2.cell(rr, 3, it["day"])
            ws2.cell(rr, 4, it["origin"])
            ws2.cell(rr, 5, _safe_cell(it["algorithm"]))
            ws2.cell(rr, 6, it["confidence"])
            ws2.cell(rr, 7, it["initial_area_mm2"])
            ws2.cell(rr, 8, it["area_mm2"])
            ws2.cell(rr, 9, it["operator_delta_pct"])
            ws2.cell(rr, 10, it["operator_dice"])
            ws2.cell(rr, 11, _safe_cell(it["calibration_label"]))
            ws2.cell(rr, 12, _safe_cell("; ".join(it["warnings"])))
            ws2.cell(rr, 7).number_format = "0.0"
            ws2.cell(rr, 8).number_format = "0.0"
            ws2.cell(rr, 9).number_format = "+0.0;-0.0;0.0"
            ws2.cell(rr, 10).number_format = "0.000"
            rr += 1
    _auto_fit_columns(ws2)

    # --- Лист 3: Морфометрия ---
    ws3 = wb.create_sheet("Морфометрия")
    columns = CSV_COLUMNS + EXTRA_COLUMNS
    ws3.append([title for _, title in columns])
    _style_header(ws3, 1, len(columns))
    ws3.freeze_panes = "A2"
    for row in rows_morph:
        out_row = []
        for k, _ in columns:
            val_cell = row.get(k)
            if k == "measured_at" and val_cell:
                val_cell = _local_date(val_cell, tz_minutes)
            out_row.append(_safe_cell(val_cell))
        ws3.append(out_row)
    _auto_fit_columns(ws3)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
