// Какие числа показывать. Главный расчёт делает бэкенд (точнее: углы эталона с долями пикселя,
// оценка погрешности, предупреждения). Пока ответ не пришёл — например, во время перетаскивания —
// показываем быстрый расчёт в браузере из geometry.ts
import { areaMm2, MARKER_MM, markerQuality, perimeterMm } from './geometry.ts'
import type { Area, Photo, Pt, Warning } from './types'

const r2 = (v: number) => Math.round(v * 100) / 100

// Отпечаток точек: по нему видно, для каких координат посчитано число с сервера
export const pointsSig = (pts: Pt[]) => pts.map((p) => `${r2(p.x)},${r2(p.y)}`).join(';')

export function squareSizeMmOf(photo: Pick<Photo, 'markerSizeMm'>): number {
  const mm = photo.markerSizeMm ?? MARKER_MM
  return Number.isFinite(mm) && mm > 0 ? mm : MARKER_MM
}

export function markerMmOf(photo: Pick<Photo, 'segment' | 'markerSizeMm'>): number {
  if (photo.segment) return MARKER_MM
  return squareSizeMmOf(photo)
}

// Отпечаток калибровки: различает квадрат, его сторону в мм, отрезок и смену длины отрезка
export function calibrationSig(photo: Pick<Photo, 'marker' | 'segment' | 'markerSizeMm'>): string | null {
  if (photo.segment) return `seg:${pointsSig([photo.segment.a, photo.segment.b])}:${r2(photo.segment.mm)}`
  if (!photo.marker) return null
  const mm = markerMmOf(photo)
  return mm === MARKER_MM ? pointsSig(photo.marker) : `sq:${r2(mm)}:${pointsSig(photo.marker)}`
}

export type Scale = {
  ppm: number // пикселей фото в 1 мм
  sidePx: number
  areaErrorPct: number
  small: boolean
  skewed: boolean
  warnings: Warning[] // предупреждения бэкенда об эталоне
  fromServer: boolean
}

export function scaleOf(photo: Photo): Scale | null {
  if (!photo.marker) return null
  const mm = markerMmOf(photo)
  const local = markerQuality(photo.marker, mm)
  const s = photo.server
  const sig = calibrationSig(photo)
  if (s && sig && s.sig === sig) {
    return { ...local, ppm: s.pxPerMm, areaErrorPct: s.uncertaintyPct, warnings: s.warnings, fromServer: true }
  }
  return { ...local, warnings: [], fromServer: false }
}

export type AreaValue = { mm2: number; perimeterMm: number; errorPct: number; warnings: Warning[]; fromServer: boolean }

export function areaOf(photo: Photo, area: Area): AreaValue | null {
  if (!photo.marker) return null
  const mm = markerMmOf(photo)
  const s = area.server
  const sig = calibrationSig(photo)
  if (s && sig && s.sig === `${sig}|${pointsSig(area.points)}`) {
    return { mm2: s.areaMm2, perimeterMm: s.perimeterMm, errorPct: s.uncertaintyPct, warnings: s.warnings, fromServer: true }
  }
  return {
    mm2: areaMm2(area.points, photo.marker, mm),
    perimeterMm: perimeterMm(area.points, photo.marker, mm),
    errorPct: markerQuality(photo.marker, mm).areaErrorPct,
    warnings: [],
    fromServer: false,
  }
}

// Сумма по всем замкнутым областям фото
export function totalsOf(photo: Photo) {
  const values = photo.areas.filter((a) => a.closed).map((a) => areaOf(photo, a))
  const ok = values.filter((v): v is AreaValue => v !== null)
  const warnings = new Map<string, Warning>()
  ok.forEach((v) => v.warnings.forEach((w) => warnings.set(w.code, w)))
  return {
    count: ok.length,
    mm2: ok.reduce((s, v) => s + v.mm2, 0),
    perimeterMm: ok.reduce((s, v) => s + v.perimeterMm, 0),
    errorPct: ok.length ? Math.max(...ok.map((v) => v.errorPct)) : 0,
    warnings: [...warnings.values()],
  }
}
