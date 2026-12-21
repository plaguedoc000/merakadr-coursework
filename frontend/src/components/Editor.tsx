import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, Check, CircleDot, Minus, Paintbrush, Plus, RotateCcw, ScanSearch, Shapes, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import ImageStage, { MAX_ZOOM, type Line, type Norm } from '@/components/ImageStage'
import Workspace, { AreaRow, REDO_ARROW, StageTitle, ToolRail, UNDO_ARROW, type CalibrationPill } from '@/components/Workspace'
import { api, type RefineMode, type RefineStrategy } from '@/lib/api'
import { fmt, formatAreaMm2, formatLengthMm } from '@/lib/format'
import { isConvex, MARKER_MM, orderQuad, segmentQuad, selfIntersects, sides } from '@/lib/geometry'
import {
  formatSquareInput,
  formatSquareMm,
  parseSquareSizeInput,
  roundSquareMm,
  SQUARE_MAX_MM,
  SQUARE_MIN_MM,
  SQUARE_PRESETS,
  type SquareUnit,
} from '@/lib/markerSize'
import { areaSig, pointsSig, scaleOf, squareSizeMmOf, totalsOf } from '@/lib/measure'
import { newId, scaleFromServer } from '@/lib/photos'
import type { Area, Photo, Pt, Segment, Tool, Warning } from '@/lib/types'
import { useMobile } from '@/lib/useMobile'
import { cn } from '@/lib/utils'

type Snapshot = Pick<Photo, 'marker' | 'segment' | 'markerSizeMm' | 'markerSource' | 'areas'> & { draft: Pt[] }

type Props = {
  photo: Photo
  norm: Norm | null
  picking: boolean
  otherSquareSizes?: number[]
  onApplySquareSizeToFolder?: (mm: number) => void
  onOpenCalibration?: () => void
  onOpenMetrics?: () => void
  reviewBanner?: ReactNode
  toolRequest?: { tool: Tool; seq: number } | null
  onChange: (fn: (p: Photo) => Partial<Photo>) => void
}

const ZOOMS = [1, 1.5, 2, 3, 4, 6, MAX_ZOOM]
const ROUTINE_WARNINGS = new Set(['HIGH_UNCERTAINTY', 'VERIFY_PITCH', 'VERIFY_SCALE', 'FIXED_SETUP'])

function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x
    const yi = poly[i].y
    const xj = poly[j].x
    const yj = poly[j].y
    const hit = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi
    if (hit) inside = !inside
  }
  return inside
}

function areaCenter(poly: Pt[]): Pt {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const p of poly) {
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y
    if (p.y > maxY) maxY = p.y
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }
}

export default function Editor({
  photo,
  norm,
  picking,
  otherSquareSizes = [],
  onApplySquareSizeToFolder,
  onOpenCalibration,
  onOpenMetrics,
  reviewBanner,
  toolRequest,
  onChange,
}: Props) {
  const [tool, setTool] = useState<Tool | null>(null)
  const [zoom, setZoom] = useState(1)
  const [history, setHistory] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])
  const [markerDraft, setMarkerDraft] = useState<Pt[]>([])
  const [draft, setDraft] = useState<Pt[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [ruler, setRuler] = useState<Line | null>(null)
  const [busy, setBusy] = useState(false)
  const [refinement, setRefinement] = useState<RefineMode>('new')
  const [strategy, setStrategy] = useState<RefineStrategy>('auto')
  const [showAutoTuning, setShowAutoTuning] = useState(false)
  const [brushSize, setBrushSize] = useState<number | null>(null)
  const [tolerance, setTolerance] = useState(25)
  const [detectHoles, setDetectHoles] = useState(true)
  const [holeTarget, setHoleTarget] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mobile = useMobile()

  const lastToolSeq = useRef(toolRequest?.seq ?? 0)
  useEffect(() => {
      if (toolRequest && toolRequest.seq !== lastToolSeq.current) {
      lastToolSeq.current = toolRequest.seq
      setHoleTarget(null)
      setBrushSize(null)
      setRefinement('new')
      setDraft([])
      setMarkerDraft([])
      setRuler(null)
      setTool(toolRequest.tool)
    }
  }, [toolRequest])

  const sqMm = squareSizeMmOf(photo)
  const [sizeUnit, setSizeUnit] = useState<SquareUnit>('mm')
  const sizeUnitRef = useRef<SquareUnit>(sizeUnit)
  sizeUnitRef.current = sizeUnit
  const [sizeInput, setSizeInput] = useState(() => formatSquareInput(sqMm, 'mm'))
  const [sizeError, setSizeError] = useState<string | null>(null)

  useEffect(() => {
    setSizeInput(formatSquareInput(sqMm, sizeUnitRef.current))
    setSizeError(null)
  }, [sqMm])

  const closedAreas = photo.areas.filter((a) => a.closed)
  const selected = closedAreas.find((a) => a.id === selectedId) ?? null
  const toDelete = selected ?? (closedAreas.length === 1 ? closedAreas[0] : null)

  function currentSnapshot(): Snapshot {
    return {
      marker: photo.marker,
      segment: photo.segment,
      markerSizeMm: photo.markerSizeMm,
      markerSource: photo.markerSource,
      areas: photo.areas,
      draft,
    }
  }

  function remember() {
    const snap = currentSnapshot()
    setHistory((h) => [...h.slice(-49), snap])
    setFuture([])
  }

  function applySnapshot(snap: Snapshot) {
    setMarkerDraft([])
    setDraft(snap.draft)
    onChange(() => ({
      marker: snap.marker,
      segment: snap.segment,
      markerSizeMm: snap.markerSizeMm,
      markerSource: snap.markerSource,
      areas: snap.areas,
    }))
  }

  function undo() {
    if (draft.length) {
      setDraft((d) => d.slice(0, -1))
      return
    }
    if (markerDraft.length) {
      setMarkerDraft((d) => d.slice(0, -1))
      return
    }
    const last = history[history.length - 1]
    if (!last) return
    setFuture((f) => [...f.slice(-49), currentSnapshot()])
    setHistory((h) => h.slice(0, -1))
    applySnapshot(last)
  }

  function redo() {
    const next = future[future.length - 1]
    if (!next) return
    setHistory((h) => [...h.slice(-49), currentSnapshot()])
    setFuture((f) => f.slice(0, -1))
    applySnapshot(next)
  }

  function addAreas(polys: Pt[][], replaceId?: string) {
    const ok = polys.filter((p) => p.length >= 3 && !selfIntersects(p))
    if (!ok.length) {
      toast.error(polys.some((p) => p.length >= 3) ? 'Контур пересекает сам себя — поправьте точки' : 'Область слишком маленькая')
      return false
    }
    const added: Area[] = ok.map((points) => ({ id: newId('a'), points, closed: true }))
    remember()
    onChange((ph) => ({ areas: [...ph.areas.filter((a) => a.id !== replaceId), ...added] }))
    setSelectedId(added[0].id)
    return true
  }

  function closeDraft() {
    if (draft.length < 3) {
      toast.error('Нужно хотя бы 3 точки, чтобы получилась область')
      return
    }
    if (holeTarget && photo.serverId) {
      const area = photo.areas.find(a => a.id === holeTarget)
      if (!area || busyRef.current) return
      const holes = [...(area.holes ?? []), draft]
      busyRef.current = true
      setBusy(true)
      api.validateArea(photo.serverId, area.points, holes).then(() => {
        remember()
        onChange(ph => ({ areas: ph.areas.map(a => a.id === area.id ? { ...a, holes, origin: 'corrected' } : a) }))
        setDraft([])
        setHoleTarget(null)
        setSelectedId(area.id)
      }).catch(e => toast.error(e.message)).finally(() => { busyRef.current = false; setBusy(false) })
      return
    }
    if (addAreas([draft])) setDraft([])
  }

  function cancelDraft() {
    setHoleTarget(null)
    if (!draft.length) return
    remember()
    setDraft([])
  }

  function draftPoint(p: Pt) {
    setDraft((d) => [...d, p])
    setSelectedId(null)
  }

  async function wand(p: Pt, add: boolean, end?: Pt) {
    if (!photo.serverId || busyRef.current) return
    const mode = add ? 'add' : refinement
    const target = mode === 'new' ? null : toDelete
    if (mode !== 'new' && !target) return toast.error('Сначала выберите область')
    busyRef.current = true
    setBusy(true)
    try {
      const res = await api.refine(photo.serverId, p, mode, target, tolerance, detectHoles, end, strategy)
      res.warnings.forEach(w => toast.warning(w.message))
      const convert = (ring: [number, number][]) => ring.map(([x, y]) => ({ x, y }))
      const added: Area[] = res.regions.map((r, i) => {
        const pts = convert(r.points)
        const existingProv = i === 0 && target?.provenance ? target.provenance : undefined
        return {
          id: !i && target ? target.id : newId('a'),
          points: pts,
          holes: r.holes.map(convert),
          closed: true,
          origin: target ? 'corrected' : 'click',
          provenance:
            existingProv ??
            (res.algorithm
              ? {
                  algorithm: res.algorithm,
                  confidence: res.confidence,
                  spread_pct: res.spread_pct,
                  initial_points: pts,
                }
              : undefined),
        }
      })
      const targetId = target?.id
      let replaceId = targetId
      if (mode === 'new' && !replaceId) {
        const probe = end ? { x: (p.x + end.x) / 2, y: (p.y + end.y) / 2 } : p
        const minX = end ? Math.min(p.x, end.x) : 0
        const maxX = end ? Math.max(p.x, end.x) : 0
        const minY = end ? Math.min(p.y, end.y) : 0
        const maxY = end ? Math.max(p.y, end.y) : 0
        const hit = photo.areas.find((a) => {
          if (!a.closed || a.points.length < 3) return false
          if (pointInPolygon(probe, a.points)) return true
          if (end) {
            const c = areaCenter(a.points)
            return c.x >= minX && c.x <= maxX && c.y >= minY && c.y <= maxY
          }
          return false
        })
        if (hit) replaceId = hit.id
      }
      remember()
      onChange(ph => ({ areas: [...ph.areas.filter(a => a.id !== replaceId), ...added] }))
      setSelectedId(added[0].id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось найти контур. Обведите объект в «Области»')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function redetectMarker() {
    if (!photo.serverId || busyRef.current) return
    const parsed = parseSquareSizeInput(sizeInput, sizeUnit)
    const targetMm = parsed.ok ? parsed.mm : sqMm
    busyRef.current = true
    setBusy(true)
    try {
      const img = await api.detectMarker(photo.serverId, targetMm)
      const next = scaleFromServer(img)
      if (!next.marker || !img.detection?.found) {
        toast.warning('Автопоиск не нашёл квадрат — поставьте 4 угла вручную или используйте «Отрезок»')
        return
      }
      remember()
      setMarkerDraft([])
      const nextSig = next.server?.sig ?? null
      const measByPts = new Map(
        img.measurements
          .filter((m) => m.shape === 'polygon' && m.points && m.area_mm2 != null)
          .map((m) => [pointsSig(m.points!.map(([x, y]) => ({ x, y }))), m]),
      )
      onChange((ph) => ({
        ...next,
        review: null,
        areas: ph.areas.map((a) => {
          if (!a.closed || !nextSig) return { ...a, server: null }
          const pSig = areaSig(a)
          const m = measByPts.get(pointsSig(a.points))
          return m
            ? {
                ...a,
                intensity: m.intensity,
                server: {
                  sig: `${nextSig}|${pSig}`,
                  metrics: m,
                  areaMm2: m.area_mm2!,
                  perimeterMm: m.perimeter_mm ?? 0,
                  uncertaintyPct: m.uncertainty_pct ?? 0,
                  warnings: m.warnings,
                },
              }
            : { ...a, server: null }
        }),
      }))
      toast.success('Эталон найден автоматически')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось запустить автопоиск эталона')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function clearMarkerForRedraw() {
    remember()
    setMarkerDraft([])
    onChange(() => ({ marker: null, segment: null, markerSource: null, server: null }))
    setTool('marker')
  }

  function setSquareSize(mm: number) {
    const rounded = roundSquareMm(mm)
    if (!Number.isFinite(rounded) || rounded < SQUARE_MIN_MM || rounded > SQUARE_MAX_MM) return
    setSizeError(null)
    setSizeInput(formatSquareInput(rounded, sizeUnit))
    if (rounded === sqMm) return
    remember()
    onChange(() => ({ markerSizeMm: rounded }))
  }

  function switchSizeUnit(nextUnit: SquareUnit) {
    if (nextUnit === sizeUnit) return
    const parsed = parseSquareSizeInput(sizeInput, sizeUnit)
    const baseMm = parsed.ok ? parsed.mm : sqMm
    setSizeUnit(nextUnit)
    setSizeInput(formatSquareInput(baseMm, nextUnit))
    setSizeError(null)
  }

  function commitSquareSize(revertOnError = false): boolean {
    const parsed = parseSquareSizeInput(sizeInput, sizeUnit)
    if (!parsed.ok) {
      if (revertOnError) {
        if (sizeInput.trim() !== '') toast.error(parsed.error, { id: 'square-size-err' })
        setSizeInput(formatSquareInput(sqMm, sizeUnit))
        setSizeError(null)
      } else {
        setSizeError(parsed.error)
        toast.error(parsed.error, { id: 'square-size-err' })
      }
      return false
    }
    setSquareSize(parsed.mm)
    return true
  }

  function submitSquareSize(e: FormEvent) {
    e.preventDefault()
    if (commitSquareSize(false)) {
      ;(document.activeElement as HTMLElement | null)?.blur?.()
    }
  }

  function applySquareSizeToFolder() {
    const parsed = parseSquareSizeInput(sizeInput, sizeUnit)
    if (!parsed.ok) {
      setSizeError(parsed.error)
      toast.error(parsed.error, { id: 'square-size-err' })
      return
    }
    if (parsed.mm !== sqMm) setSquareSize(parsed.mm)
    onApplySquareSizeToFolder?.(parsed.mm)
  }

  function deleteAreaById(id?: string | null) {
    const victim = id ? closedAreas.find((a) => a.id === id) : toDelete
    if (!victim) {
      if (closedAreas.length) toast.error('Выберите область, которую нужно удалить: щёлкните по ней')
      return
    }
    remember()
    onChange((ph) => ({ areas: ph.areas.filter((a) => a.id !== victim.id) }))
    if (selectedId === victim.id) setSelectedId(null)
  }

  function markerPoint(p: Pt) {
    const next = [...markerDraft, p]
    if (next.length < 4) {
      setMarkerDraft(next)
      return
    }
    const ordered = orderQuad(next)
    if (!isConvex(ordered) || Math.min(...sides(ordered)) < 4) {
      toast.error('Углы эталона должны образовывать выпуклый квадрат (сторона не меньше 4 пикс.)')
      return
    }
    remember()
    onChange(() => ({ marker: ordered, segment: null, markerSource: 'manual' }))
    setMarkerDraft([])
    setTool(null)
  }

  function setSegment(seg: Segment) {
    onChange(() => ({ segment: seg, marker: segmentQuad(seg), markerSource: 'manual' }))
  }

  function rulerToSegment(mm: number) {
    if (!ruler) return
    if (Math.hypot(ruler.b.x - ruler.a.x, ruler.b.y - ruler.a.y) < 4) {
      toast.error('Отрезок слишком короткий — протяните линию по шкале линейки')
      return
    }
    remember()
    setSegment({ a: ruler.a, b: ruler.b, mm })
    setRuler(null)
  }

  function segmentLength(mm: number) {
    if (!photo.segment || mm === photo.segment.mm) return
    remember()
    setSegment({ ...photo.segment, mm })
  }

  function movePoint(areaId: string, i: number, p: Pt, nextPoints?: Pt[]) {
    onChange((ph) => ({
      areas: ph.areas.map((a) =>
        a.id === areaId ? { ...a, points: nextPoints ?? a.points.map((q, j) => (j === i ? p : q)) } : a,
      ),
    }))
  }

  function insertPoint(areaId: string, afterIndex: number, p: Pt) {
    remember()
    onChange((ph) => ({
      areas: ph.areas.map((a) => {
        if (a.id !== areaId) return a
        const next = [...a.points]
        next.splice(afterIndex + 1, 0, p)
        return { ...a, points: next }
      }),
    }))
  }

  function deletePoint(areaId: string, index: number) {
    const target = photo.areas.find((a) => a.id === areaId)
    if (!target || target.points.length <= 3) {
      toast.info('В контуре должно остаться не меньше 3 точек')
      return
    }
    remember()
    onChange((ph) => ({
      areas: ph.areas.map((a) => (a.id === areaId ? { ...a, points: a.points.filter((_, j) => j !== index) } : a)),
    }))
  }

  function switchTool(next: Tool | null) {
    setHoleTarget(null)
    setRefinement('new')
    if (next !== 'area' && draft.length) {
      if (draft.length >= 3) closeDraft()
      else cancelDraft()
    }
    setTool(next)
    setRuler(null)
    if (next !== 'marker') setMarkerDraft([])
  }

  function zoomBy(step: 1 | -1) {
    setZoom((z) =>
      step > 0 ? (ZOOMS.find((v) => v > z + 1e-6) ?? MAX_ZOOM) : ([...ZOOMS].reverse().find((v) => v < z - 1e-6) ?? 1),
    )
  }

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandler.current = (e: KeyboardEvent) => {
    if (document.querySelector('dialog[open]') || e.defaultPrevented) return
    if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
    const key = e.key.toLowerCase()
    if ((key === 'z' || key === 'я') && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      if (e.shiftKey) redo()
      else undo()
      return
    }
    if ((key === 'y' || key === 'н') && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      redo()
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (key === 'escape') {
      if (draft.length) cancelDraft()
      else if (markerDraft.length) setMarkerDraft([])
      else if (ruler) setRuler(null)
      else if (selected) setSelectedId(null)
      else if (!picking) switchTool(null)
      return
    }
    const actions: Record<string, () => void> = {
      e: () => switchTool('marker'),
      у: () => switchTool('marker'),
      s: () => switchTool('segment'),
      ы: () => switchTool('segment'),
      a: () => switchTool('area'),
      ф: () => switchTool('area'),
      w: () => switchTool('auto'),
      ц: () => switchTool('auto'),
      p: undo,
      з: undo,
      r: () => switchTool('ruler'),
      к: () => switchTool('ruler'),
      '+': () => zoomBy(1),
      '=': () => zoomBy(1),
      '-': () => zoomBy(-1),
      ...(draft.length ? { enter: closeDraft } : {}),
      delete: () => (draft.length || markerDraft.length ? undo() : deleteAreaById()),
      backspace: () => (draft.length || markerDraft.length ? undo() : deleteAreaById()),
    }
    const action = actions[key]
    if (!action) return
    e.preventDefault()
    action()
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const scale = scaleOf(photo)
  const totals = totalsOf(photo)
  const hasArea = !!photo.marker && totals.count > 0
  const formattedArea = hasArea ? formatAreaMm2(totals.mm2) : { value: '—', unit: 'мм²', secondary: null }
  const area = formattedArea.value
  const areaUnit = formattedArea.unit
  const areaCm2 = formattedArea.secondary

  const allWarningsMap = new Map<string, Warning>()
  for (const w of scale?.warnings ?? []) if (!ROUTINE_WARNINGS.has(w.code)) allWarningsMap.set(w.code, w)
  for (const w of totals.warnings) if (!ROUTINE_WARNINGS.has(w.code)) allWarningsMap.set(w.code, w)
  const allWarnings = [...allWarningsMap.values()]

  const parsedLive = parseSquareSizeInput(sizeInput, sizeUnit)
  const sizeDirty = !parsedLive.ok || parsedLive.mm !== sqMm
  const targetSqMm = parsedLive.ok ? parsedLive.mm : sqMm
  const isCustomSize = !SQUARE_PRESETS.includes(sqMm as (typeof SQUARE_PRESETS)[number])
  const otherDiffCount = otherSquareSizes.filter((mm) => mm !== targetSqMm).length

  const cal = photo.server?.calibration
  const formatBadge =
    photo.format === 'TIFF' ? `TIFF ${photo.bitDepth ?? 8} бит${photo.morePages ? ' · стр. 1' : ''}` : null

  const calibrationPill: CalibrationPill | null = onOpenCalibration
    ? !scale
      ? { label: 'Задать эталон', warn: true, onClick: onOpenCalibration }
      : cal?.reference === 'grid'
        ? { label: 'Сетка', detail: `шаг ${fmt(cal.pitch_mm ?? 1, (cal.pitch_mm ?? 1) % 1 ? 2 : 0)} мм`, onClick: onOpenCalibration }
        : cal?.reference === 'ruler'
          ? { label: 'Линейка', detail: cal.segment_mm ? formatLengthMm(cal.segment_mm) : undefined, onClick: onOpenCalibration }
          : cal?.reference === 'scale_bar'
            ? { label: 'Плашка', detail: cal.segment_mm ? formatLengthMm(cal.segment_mm) : undefined, onClick: onOpenCalibration }
            : cal?.reference === 'frame'
              ? { label: 'Рамка', detail: cal.paper, onClick: onOpenCalibration }
              : cal?.reference === 'preset'
                ? { label: 'Оптика', detail: cal.label, onClick: onOpenCalibration }
                : photo.segment
                  ? { label: 'Отрезок', detail: formatLengthMm(photo.segment.mm), onClick: onOpenCalibration }
                  : { label: 'Квадрат', detail: formatSquareMm(sqMm), onClick: onOpenCalibration }
    : null

  const canUndo = history.length > 0 || draft.length > 0 || markerDraft.length > 0
  const canRedo = future.length > 0

  // Контекстная панель на десктопе показывается только тогда, когда реально нужны кнопки действий
  const showDesktopBar =
    (!photo.marker && !tool) ||
    tool === 'marker' ||
    (tool === 'area' && draft.length > 0 && !holeTarget) ||
    (tool === 'ruler' && !!ruler)

  let mobileHint = ''
  if (tool === 'marker') {
    mobileHint = markerDraft.length ? `Угол ${markerDraft.length + 1} из 4` : 'Тяните уголки рамки'
  } else if (tool === 'segment') {
    mobileHint = photo.segment ? 'Тяните концы отрезка' : 'Протяните линию по шкале'
  } else if (tool === 'auto') {
    mobileHint = refinement === 'add' ? 'Нажмите, чтобы добавить часть' : refinement === 'subtract' ? 'Нажмите, чтобы убрать лишнее' : 'Клик по объекту или рамка вокруг'
  } else if (tool === 'area') {
    mobileHint = holeTarget ? (draft.length ? `Отверстие: точек ${draft.length}` : 'Обведите отверстие внутри') : draft.length ? `Точек: ${draft.length}` : 'Ставьте точки по краю'
  } else if (tool === 'ruler') {
    mobileHint = 'Протяните линию на фото'
  } else if (!photo.marker) {
    mobileHint = 'Эталон не задан'
  }
  const showMobileBar = !!(mobileHint || canUndo || canRedo || (toDelete && !draft.length) || (tool === 'area' && draft.length >= 3) || tool === 'marker' || tool === 'segment')

  const squareControls = (compact: boolean) => (
    <>
      {!compact && <span className="text-lab-text/80">Сторона:</span>}
      <div className="flex items-center gap-1">
        {SQUARE_PRESETS.map((mm) => (
          <button
            key={mm}
            type="button"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => setSquareSize(mm)}
            aria-pressed={sqMm === mm}
            title={`Квадрат ${mm}×${mm} мм${mm === MARKER_MM ? ' (по умолчанию)' : ''}`}
            className={cn(
              'h-7 border font-semibold transition-colors',
              compact ? 'px-1.5 text-[11px]' : 'px-2 text-[11px]',
              sqMm === mm
                ? 'border-lab-blue bg-lab-blue text-white'
                : 'border-lab-sky/35 text-lab-text/85 hover:border-lab-sky hover:text-white',
            )}
          >
            {compact
              ? sizeUnit === 'cm'
                ? mm / 10
                : mm
              : sizeUnit === 'cm'
                ? `${mm / 10} см`
                : `${mm} мм`}
          </button>
        ))}
      </div>

      <form
        onSubmit={submitSquareSize}
        className={cn(
          'flex h-7 items-center border bg-[#060817] transition-colors',
          sizeError
            ? 'border-lab-red shadow-[0_0_10px_rgba(224,30,60,.35)]'
            : isCustomSize
              ? 'border-lab-blue shadow-[0_0_10px_rgba(81,112,255,.3)]'
              : 'border-lab-sky/40 focus-within:border-lab-blue',
        )}
        title={sizeError ?? 'Произвольная сторона квадрата (от 0,5 до 10 000 мм)'}
      >
        <input
          value={sizeInput}
          onChange={(e) => {
            setSizeInput(e.target.value)
            if (sizeError) setSizeError(null)
          }}
          onBlur={() => commitSquareSize(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setSizeInput(formatSquareInput(sqMm, sizeUnit))
              setSizeError(null)
              e.currentTarget.blur()
            }
          }}
          inputMode="decimal"
          aria-label={`Сторона квадрата, ${sizeUnit === 'cm' ? 'см' : 'мм'}`}
          placeholder={sizeUnit === 'cm' ? '1' : '10'}
          className={cn(
            'h-full bg-transparent text-right text-[11.5px] font-semibold text-white tabular-nums outline-none placeholder:text-lab-text/35',
            compact ? 'w-[50px] px-1.5' : 'w-[62px] px-2',
          )}
        />
        <div className="flex h-full border-l border-lab-sky/25">
          {(['mm', 'cm'] as const).map((u) => (
            <button
              key={u}
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => switchSizeUnit(u)}
              aria-pressed={sizeUnit === u}
              className={cn(
                'flex h-full items-center px-1.5 text-[10.5px] font-semibold transition-colors',
                sizeUnit === u ? 'bg-lab-blue/35 text-white' : 'text-lab-text/60 hover:text-white',
              )}
            >
              {u === 'mm' ? 'мм' : 'см'}
            </button>
          ))}
        </div>
        {sizeDirty && (
          <button
            type="submit"
            onPointerDown={(e) => e.preventDefault()}
            aria-label="Применить сторону квадрата"
            className="flex h-full items-center border-l border-lab-blue bg-lab-blue px-2 text-[10.5px] font-semibold text-white hover:brightness-110"
          >
            {compact ? <Check className="size-3.5" aria-hidden="true" /> : 'OK'}
          </button>
        )}
      </form>

      {otherDiffCount > 0 && onApplySquareSizeToFolder && (
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={applySquareSizeToFolder}
          title={`Применить сторону ${formatSquareMm(targetSqMm)} ко всем фото с квадратным эталоном в этой папке`}
          className={cn(
            'h-7 border border-lab-sky/40 bg-lab-blue/12 font-medium text-[#9BB8FF] transition-colors hover:border-lab-blue hover:bg-lab-blue/25 hover:text-white',
            compact ? 'px-2 text-[10.5px]' : 'px-2.5 text-[11px]',
          )}
        >
          Ко всем ({otherDiffCount + 1})
        </button>
      )}

      {!compact && markerDraft.length > 0 && <span className="ml-1 font-medium text-white">Угол {markerDraft.length + 1} из 4</span>}

      <div className="ml-auto flex items-center gap-1.5">
        {photo.marker && !photo.segment && (
          <button
            type="button"
            onClick={clearMarkerForRedraw}
            aria-label="Перерисовать квадрат"
            title="Перерисовать квадрат заново"
            className={cn(
              'flex h-7 items-center border border-lab-sky/40 text-[11px] font-medium text-lab-text hover:border-lab-blue hover:text-white',
              compact ? 'w-7 justify-center' : 'gap-1.5 px-2.5',
            )}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {!compact && 'Перерисовать'}
          </button>
        )}
        {photo.serverId && (
          <button
            type="button"
            onClick={() => void redetectMarker()}
            disabled={busy}
            aria-label="Автопоиск эталона"
            title="Найти квадрат автоматически"
            className={cn(
              'flex h-7 items-center border border-lab-blue/70 bg-lab-blue/18 text-[11px] font-medium text-white hover:bg-lab-blue/30 disabled:opacity-45',
              compact ? 'w-7 justify-center' : 'gap-1.5 px-2.5',
            )}
          >
            <ScanSearch className="size-3.5" aria-hidden="true" />
            {!compact && 'Автопоиск'}
          </button>
        )}
      </div>
    </>
  )

  return (
    <Workspace
      rail={
        <ToolRail
          tool={tool}
          canUndo={canUndo}
          canRedo={canRedo}
          canDelete={!!toDelete}
          zoom={zoom}
          onTool={(t) => switchTool(tool === t ? null : t)}
          onUndo={undo}
          onRedo={redo}
          onDelete={() => deleteAreaById()}
          onZoom={zoomBy}
          onZoomReset={() => setZoom(1)}
          refTool={photo.segment ? 'segment' : 'marker'}
        />
      }
    >
      {reviewBanner}

      <StageTitle
        name={photo.name}
        formatBadge={formatBadge}
        normed={!!norm}
        reviewBadge={reviewBanner ? null : photo.review}
        calibrationPill={calibrationPill}
      />

      {/* Десктоп: панель появляется только когда нужны конкретные кнопки (нет эталона, настройка квадрата, незамкнутый контур) */}
      {!mobile && showDesktopBar && (
        <div
          className={cn(
            'flex min-h-9 shrink-0 flex-wrap items-center gap-2 border px-3 py-1.5 font-mono text-xs',
            !photo.marker && !tool ? 'border-lab-warn/60 bg-lab-warn/10' : 'border-lab-sky/25 bg-[#0A0D22]/90',
          )}
        >
          {!photo.marker && !tool && (
            <>
              <span className="mr-auto flex items-center gap-1.5 font-medium text-lab-warn">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                Эталон не найден — выберите способ калибровки
              </span>
              {onOpenCalibration && (
                <button
                  type="button"
                  onClick={onOpenCalibration}
                  className="h-7 border border-lab-blue bg-lab-blue px-2.5 text-[11px] font-semibold text-white hover:brightness-110"
                >
                  АВТОПОИСК / ПРЕСЕТ
                </button>
              )}
              <button
                type="button"
                onClick={() => switchTool('marker')}
                className="h-7 border border-lab-blue bg-lab-blue/20 px-2.5 text-[11px] font-semibold text-white hover:bg-lab-blue/35"
              >
                КВАДРАТ
              </button>
              <button
                type="button"
                onClick={() => switchTool('segment')}
                className="h-7 border border-lab-sky/50 px-2.5 text-[11px] font-medium text-white hover:border-lab-sky hover:bg-lab-blue/15"
              >
                ОТРЕЗОК
              </button>
            </>
          )}

          {tool === 'marker' && squareControls(false)}

          {tool === 'area' && draft.length > 0 && !holeTarget && (
            <>
              <span className="mr-auto font-medium text-white">Точек: {draft.length}</span>
              {draft.length >= 3 && (
                <button
                  type="button"
                  onClick={closeDraft}
                  className="h-7 bg-lab-red px-3 text-[11px] font-semibold tracking-[.06em] text-white hover:brightness-110"
                >
                  ЗАМКНУТЬ (Enter)
                </button>
              )}
              <button
                type="button"
                onClick={cancelDraft}
                className="h-7 border border-lab-sky/40 px-2.5 text-[11px] text-lab-text hover:border-lab-red/60 hover:text-white"
              >
                Сбросить
              </button>
            </>
          )}

          {tool === 'ruler' && ruler && (
            <button
              type="button"
              onClick={() => setRuler(null)}
              className="ml-auto h-7 border border-lab-sky/40 px-2.5 text-[11px] text-lab-text hover:border-lab-sky hover:text-white"
            >
              Очистить линейку (Esc)
            </button>
          )}
        </div>
      )}

      {/* Мобильный: компактная панель выбора стороны квадрата появляется только в инструменте «Квадрат» */}
      {mobile && tool === 'marker' && (
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border border-lab-sky/25 bg-[#0A0D22]/90 px-2 py-1 font-mono text-xs">
          {squareControls(true)}
        </div>
      )}

      {tool === 'auto' && (
        <div className="flex min-h-9 shrink-0 flex-col border border-lab-sky/25 bg-[#0A0D22]/90 font-mono text-xs">
          <div className="flex min-h-9 flex-wrap items-center gap-2 px-2.5 py-1.5 lg:px-3">
            <div className="flex shrink-0 border border-lab-sky/35" role="group" aria-label="Режим автовыделения">
              {([
                ['new', 'Выделить', null],
                ['add', 'Добавить', <Plus key="p" className="size-3" aria-hidden="true" />],
                ['subtract', 'Убрать', <Minus key="m" className="size-3" aria-hidden="true" />],
              ] as const).map(([v, text, icon]) => (
                <button
                  key={v}
                  type="button"
                  disabled={v !== 'new' && !toDelete}
                  aria-pressed={refinement === v}
                  title={
                    v === 'new'
                      ? 'Выделить новый объект (клик внутри или рамка)'
                      : v === 'add'
                        ? 'Присоединить пропущенный фрагмент к текущей области (или Shift + клик)'
                        : 'Исключить тень, блик или фон из текущей области'
                  }
                  onClick={() => {
                    setBrushSize(null)
                    setRefinement(v)
                  }}
                  className={cn(
                    'flex h-7 items-center gap-1 px-2.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35',
                    refinement === v
                      ? v === 'subtract'
                        ? 'bg-lab-blue text-white'
                        : 'bg-lab-red text-white'
                      : 'text-lab-text/80 hover:bg-white/[.05] hover:text-white',
                  )}
                >
                  {icon}
                  <span>{text}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={detectHoles}
              onClick={() => setDetectHoles((v) => !v)}
              title="Автоматически вычитать внутренние отверстия и просветы внутри объекта"
              className={cn(
                'flex h-7 items-center gap-1.5 border px-2.5 text-[11px] font-medium transition-colors',
                detectHoles
                  ? 'border-lab-blue/70 bg-lab-blue/20 text-white'
                  : 'border-lab-sky/30 text-lab-text/65 hover:border-lab-sky/60 hover:text-white',
              )}
            >
              <CircleDot className={cn('size-3.5 shrink-0', detectHoles ? 'text-lab-sky' : 'text-lab-text/45')} aria-hidden="true" />
              <span>Отверстия</span>
            </button>

            <button
              type="button"
              role="switch"
              disabled={!toDelete}
              aria-checked={brushSize !== null}
              onClick={() => {
                if (!selected && toDelete) setSelectedId(toDelete.id)
                setBrushSize((v) => (v === null ? 36 : null))
              }}
              title="Мягко подтянуть границу выбранного контура мышкой"
              className={cn(
                'flex h-7 items-center gap-1.5 border px-2.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35',
                brushSize !== null
                  ? 'border-lab-blue bg-lab-blue text-white'
                  : 'border-lab-sky/40 bg-lab-blue/12 text-lab-text hover:border-lab-blue hover:text-white',
              )}
            >
              <Paintbrush className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Подтянуть край</span>
            </button>
            {brushSize !== null && (
              <div className="flex shrink-0 border border-lab-sky/35" role="group" aria-label="Размер кисти">
                {([
                  [20, 'S'],
                  [36, 'M'],
                  [60, 'L'],
                ] as const).map(([sz, lbl]) => (
                  <button
                    key={lbl}
                    type="button"
                    aria-pressed={brushSize === sz}
                    onClick={() => setBrushSize(sz)}
                    className={cn(
                      'h-7 w-7 text-[10.5px] font-semibold transition-colors',
                      brushSize === sz ? 'bg-lab-red text-white' : 'text-lab-text/80 hover:text-white',
                    )}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}

            <span className="hidden text-[11px] text-lab-text/60 sm:inline">
              {brushSize !== null ? 'Тяните край контура мышкой' : 'Клик по объекту или рамка вокруг'}
            </span>

            <button
              type="button"
              aria-expanded={showAutoTuning}
              onClick={() => setShowAutoTuning((v) => !v)}
              className={cn(
                'ml-auto flex h-7 items-center gap-1.5 border px-2.5 text-[11px] font-medium transition-colors',
                showAutoTuning || strategy !== 'auto' || tolerance !== 25
                  ? 'border-lab-sky/60 bg-lab-blue/15 text-white'
                  : 'border-lab-sky/25 text-lab-text/70 hover:border-lab-sky/50 hover:text-white',
              )}
            >
              <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Настройки</span>
              {(strategy !== 'auto' || tolerance !== 25) && (
                <span className="size-1.5 rounded-full bg-lab-blue" aria-hidden="true" />
              )}
            </button>
          </div>

          {showAutoTuning && (
            <div className="flex flex-wrap items-center gap-2 border-t border-lab-sky/20 bg-[#070A1A]/90 px-2.5 py-1.5 lg:px-3">
              <div className="flex shrink-0 border border-lab-sky/35" role="group" aria-label="Метод автовыделения">
                {([
                  ['auto', 'Авто', 'Автоматический выбор между границей и цветом'],
                  ['boundary', 'По границе', 'Для ран и трансплантатов со слабым контрастом: замкнутый контур в CIE Lab'],
                  ['color', 'По цвету', 'Классическое выделение по цвету и контрасту'],
                ] as const).map(([v, label, hint]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={strategy === v}
                    title={hint}
                    onClick={() => setStrategy(v)}
                    className={cn(
                      'h-7 px-2.5 text-[11px] font-semibold transition-colors',
                      strategy === v ? 'bg-lab-blue text-white' : 'text-lab-text/80 hover:bg-white/[.05] hover:text-white',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-[11px] text-lab-text/80" title="Чувствительность к отличиям цвета и яркости">
                <span>Допуск</span>
                <input
                  aria-label="Допуск"
                  type="range"
                  min="1"
                  max="90"
                  value={tolerance}
                  className="w-24 accent-lab-blue"
                  onChange={(e) => setTolerance(Number(e.target.value))}
                />
                <span className="w-5 text-right font-semibold text-white tabular-nums">{tolerance}</span>
              </label>

              {(strategy !== 'auto' || tolerance !== 25) && (
                <button
                  type="button"
                  onClick={() => {
                    setStrategy('auto')
                    setTolerance(25)
                  }}
                  className="ml-auto text-[11px] font-medium text-lab-sky hover:text-white hover:underline"
                >
                  Сброс
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {tool === 'area' && (holeTarget || (toDelete && !draft.length)) && (
        <div
          className={cn(
            'flex min-h-9 shrink-0 flex-wrap items-center gap-2 border px-3 py-1.5 font-mono text-xs',
            holeTarget ? 'border-lab-red/60 bg-lab-red/12' : 'border-lab-sky/25 bg-[#0A0D22]/90',
          )}
        >
          {holeTarget ? (
            <>
              <span className="mr-auto font-medium text-white">
                Обведите отверстие внутри области{draft.length > 0 ? ` · точек: ${draft.length}` : ''}
              </span>
              {draft.length >= 3 && (
                <button
                  type="button"
                  onClick={closeDraft}
                  className="h-7 bg-lab-red px-3 text-[11px] font-semibold tracking-[.06em] text-white hover:brightness-110"
                >
                  ВЫЧЕСТЬ (Enter)
                </button>
              )}
              <button
                type="button"
                onClick={cancelDraft}
                className="h-7 border border-lab-sky/40 px-2.5 text-[11px] text-lab-text hover:border-lab-red/60 hover:text-white"
              >
                Отмена
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={brushSize !== null}
                onClick={() => setBrushSize((v) => (v === null ? 36 : null))}
                title="Мягкая деформация края выбранной области мышкой"
                className={cn(
                  'flex h-7 items-center gap-1.5 border px-2.5 text-[11px] font-semibold transition-colors',
                  brushSize !== null
                    ? 'border-lab-blue bg-lab-blue text-white'
                    : 'border-lab-sky/40 bg-lab-blue/12 text-lab-text hover:border-lab-blue hover:text-white',
                )}
              >
                <Paintbrush className="size-3.5" aria-hidden="true" />
                <span>Подтянуть край</span>
              </button>
              {brushSize !== null && (
                <div className="flex shrink-0 border border-lab-sky/35" role="group" aria-label="Размер кисти">
                  {([
                    [20, 'S'],
                    [36, 'M'],
                    [60, 'L'],
                  ] as const).map(([sz, lbl]) => (
                    <button
                      key={lbl}
                      type="button"
                      aria-pressed={brushSize === sz}
                      onClick={() => setBrushSize(sz)}
                      className={cn(
                        'h-7 w-7 text-[10.5px] font-semibold transition-colors',
                        brushSize === sz ? 'bg-lab-red text-white' : 'text-lab-text/80 hover:text-white',
                      )}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => { setBrushSize(null); setHoleTarget(toDelete!.id) }}
                className="flex h-7 items-center gap-1.5 border border-lab-red/60 bg-lab-red/15 px-2.5 text-[11px] font-semibold text-white hover:bg-lab-red/28"
              >
                <CircleDot className="size-3.5 text-lab-red" aria-hidden="true" />
                Вычесть отверстие
              </button>
              {!!toDelete?.holes?.length && (
                <button
                  type="button"
                  onClick={() => {
                    remember()
                    onChange((ph) => ({
                      areas: ph.areas.map((a) =>
                        a.id === toDelete.id ? { ...a, holes: a.holes?.slice(0, -1), origin: 'corrected' } : a,
                      ),
                    }))
                  }}
                  className="h-7 border border-lab-sky/40 px-2.5 text-[11px] text-lab-text hover:border-lab-sky hover:text-white"
                >
                  Убрать отверстие ({toDelete.holes.length})
                </button>
              )}
            </>
          )}
        </div>
      )}
      <ImageStage
        addMode={refinement !== 'new' || !!holeTarget}
        brushRadiusPx={(tool === 'area' || tool === 'auto') && !draft.length && !holeTarget && selected ? brushSize : null}
        photo={photo}
        tool={tool}
        zoom={zoom}
        norm={norm}
        busy={busy}
        markerDraft={markerDraft}
        draft={draft}
        selectedId={selected?.id ?? null}
        ruler={ruler}
        onDragStart={remember}
        onMarkerChange={(marker) => onChange(() => ({ marker, segment: null, markerSource: 'manual' }))}
        onMarkerPoint={markerPoint}
        onSegmentChange={setSegment}
        onSegmentLength={segmentLength}
        onRulerToSegment={rulerToSegment}
        onMovePoint={movePoint}
        onInsertPoint={insertPoint}
        onDeletePoint={deletePoint}
        onDraftPoint={draftPoint}
        onCloseDraft={closeDraft}
        onWand={wand}
        onSelectArea={setSelectedId}
        onRuler={setRuler}
        onZoom={setZoom}
        overlay={
          mobile && (
            <div className="pointer-events-none absolute right-2 bottom-2 left-2 z-10 flex items-end justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <div className="flex items-baseline gap-1.5 border border-lab-red bg-lab-bg/92 px-2.5 py-1 font-mono text-[13px] font-semibold whitespace-nowrap text-white shadow-[0_0_14px_rgba(224,30,60,.45)]">
                  <span>
                    S = {area} {areaUnit}
                  </span>
                </div>
                {onOpenMetrics && (
                  <button
                    type="button"
                    onClick={onOpenMetrics}
                    aria-label="Метрики"
                    className="pointer-events-auto flex h-[30px] items-center gap-1 border border-lab-sky/55 bg-lab-bg/92 px-2 font-mono text-[11px] font-medium text-white"
                  >
                    <Shapes className="size-3.5 text-lab-sky" aria-hidden="true" />
                    <span>Метрики</span>
                  </button>
                )}
              </div>
              {allWarnings.length > 0 && (
                <button
                  type="button"
                  onClick={() => toast.warning(allWarnings.map((w) => w.message).join(' '))}
                  className="pointer-events-auto flex items-center gap-1 border border-lab-warn/80 bg-lab-bg/92 px-2 py-1 font-mono text-[10.5px] font-medium text-lab-warn"
                >
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span>{allWarnings.length}</span>
                </button>
              )}
            </div>
          )
        }
      />

      <AreaRow
        value={area}
        unit={areaUnit}
        cm2={areaCm2}
        missingMarker={!photo.marker}
        hasMetrics={photo.areas.some((a) => a.closed)}
        onOpenMetrics={onOpenMetrics}
        onOpenCalibration={onOpenCalibration}
        warnings={allWarnings}
      />

      {mobile && showMobileBar && (
        <div className="flex h-11 shrink-0 items-center gap-1.5 font-mono text-[10px] font-semibold tracking-[.06em]">
          {(tool === 'marker' || tool === 'segment') && (
            <Toggle
              tone="blue"
              options={[
                ['КВАДРАТ', tool === 'marker', () => switchTool('marker')],
                ['ОТРЕЗОК', tool === 'segment', () => switchTool('segment')],
              ]}
            />
          )}
          <span className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-tight font-medium tracking-normal text-lab-text/80">
            {mobileHint}
          </span>
          {tool === 'area' && draft.length >= 3 && (
            <button type="button" onClick={closeDraft} className="flex h-10 shrink-0 touch-manipulation items-center bg-lab-red px-3 text-white">
              ЗАМКНУТЬ
            </button>
          )}
          {toDelete && !draft.length && (
            <button
              type="button"
              onClick={() => deleteAreaById()}
              className="flex h-10 shrink-0 touch-manipulation items-center border border-lab-red/70 px-2.5 text-[#FFB3BF]"
            >
              УДАЛИТЬ
            </button>
          )}
          <button
            type="button"
            onClick={undo}
            disabled={!canUndo}
            aria-label="Назад"
            className="flex size-10 shrink-0 touch-manipulation items-center justify-center border border-lab-sky/30 text-lab-text disabled:opacity-35"
          >
            <span className="flex size-4">{UNDO_ARROW}</span>
          </button>
          {canRedo && (
            <button
              type="button"
              onClick={redo}
              aria-label="Повторить"
              className="flex size-10 shrink-0 touch-manipulation items-center justify-center border border-lab-sky/30 text-lab-text"
            >
              <span className="flex size-4">{REDO_ARROW}</span>
            </button>
          )}
        </div>
      )}
    </Workspace>
  )
}

function Toggle({ tone, compact = false, options }: { tone: 'blue' | 'red'; compact?: boolean; options: [string, boolean, () => void][] }) {
  return (
    <div className={cn('flex shrink-0 border', tone === 'blue' ? 'border-lab-blue/60' : 'border-lab-red/60')}>
      {options.map(([label, on, pick]) => (
        <button
          key={label}
          type="button"
          onClick={pick}
          aria-pressed={on}
          className={cn(
            'flex touch-manipulation items-center font-medium focus-visible:outline-2 focus-visible:outline-lab-blue',
            compact ? 'h-6 px-2 text-[10px]' : 'h-10 px-2.5',
            on ? (tone === 'blue' ? 'bg-lab-blue text-white' : 'bg-lab-red text-white') : 'text-lab-text/75 hover:text-white',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
