import { outline } from '@/lib/measure'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Scan, StageFrame } from '@/components/Workspace'
import { fmt, displayUnit, formatLengthMm, units } from '@/lib/format'
import { clamp, isConvex, MARKER_MM, perimeterMm, sides } from '@/lib/geometry'
import { cn } from '@/lib/utils'
import type { Photo, Pt, Quad, Segment, Tool } from '@/lib/types'
import { useMobile } from '@/lib/useMobile'

type Drag =
  | { kind: 'corner'; index: number }
  | { kind: 'marker'; start: Pt; orig: Quad }
  | { kind: 'point'; areaId: string; index: number; orig: Pt[]; prevIdx?: number; nextIdx?: number }
  | { kind: 'brush'; areaId: string; last: Pt; orig: Pt[]; current: Pt[] }
  | { kind: 'tap'; start?: Pt; x: number; y: number; shift: boolean; touch: boolean }
  | { kind: 'ruler'; a: Pt }
  | { kind: 'segment'; end: 'a' | 'b' }

type Pan = { x: number; y: number; cx: number; cy: number }

export type Line = { a: Pt; b: Pt }

// Фото, приведённые к общему масштабу: размеры и пикселей в 1 мм у каждого и у этого фото
export type Norm = { list: { width: number; height: number; ppm: number }[]; ppm: number }

type Props = {
  photo: Photo
  tool: Tool | null
  zoom: number
  norm: Norm | null
  busy: boolean
  markerDraft: Pt[]
  draft: Pt[]
  selectedId: string | null
  addMode?: boolean
  brushRadiusPx?: number | null
  ruler: Line | null
  onDragStart: () => void
  onMarkerChange: (q: Quad) => void
  onMarkerPoint: (p: Pt) => void
  onSegmentChange: (seg: Segment) => void
  onSegmentLength: (mm: number) => void
  onRulerToSegment: (mm: number) => void
  onMovePoint: (areaId: string, index: number, p: Pt, nextPoints?: Pt[]) => void
  onInsertPoint?: (areaId: string, afterIndex: number, p: Pt) => void
  onDeletePoint?: (areaId: string, index: number) => void
  onDraftPoint: (p: Pt) => void
  onCloseDraft: () => void
  onWand: (p: Pt, add: boolean, end?: Pt) => void
  onSelectArea: (id: string | null) => void
  onRuler: (line: Line | null) => void
  onZoom: (zoom: number) => void
  overlay?: ReactNode
}

const RED = '#E01E3C'
const BLUE = '#5170FF'
const PAD_X = 24
const PAD_Y = 24
const PAD_MOBILE = 6
const LENS = 160
const LENS_ZOOM = 3
export const MAX_ZOOM = 8

const toPoints = (pts: Pt[]) => pts.map((p) => `${p.x},${p.y}`).join(' ')

const nearest = (pts: Pt[], p: Pt) =>
  pts.reduce((best, q, i) => (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(pts[best].x - p.x, pts[best].y - p.y) ? i : best), 0)

function sparse(points: Pt[], gap: number) {
  const out: { p: Pt; i: number }[] = []
  points.forEach((p, i) => {
    const last = out[out.length - 1]?.p
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= gap) out.push({ p, i })
  })
  const first = out[0]?.p
  const end = out[out.length - 1]?.p
  if (out.length > 3 && first && end && Math.hypot(first.x - end.x, first.y - end.y) < gap) out.pop()
  return out
}

// Плавное перетаскивание вершины: если между соседними видимыми ручками (sparse) есть скрытые
// вершины плотного автоконтура, они мягко подтягиваются по косинусному профилю без «шипов».
function smoothDragPoints(orig: Pt[], index: number, prevIdx: number | undefined, nextIdx: number | undefined, target: Pt, W: number, H: number): Pt[] | undefined {
  if (prevIdx === undefined || nextIdx === undefined) return undefined
  const n = orig.length
  const backCount = (index - prevIdx + n) % n
  const fwdCount = (nextIdx - index + n) % n
  if (backCount <= 1 && fwdCount <= 1) return undefined
  const dx = target.x - orig[index].x
  const dy = target.y - orig[index].y
  const out = orig.slice()
  out[index] = target
  for (let k = 1; k < backCount; k++) {
    const idx = (index - k + n) % n
    const w = 0.5 * (1 + Math.cos((Math.PI * k) / backCount))
    out[idx] = { x: clamp(orig[idx].x + dx * w, 0, W), y: clamp(orig[idx].y + dy * w, 0, H) }
  }
  for (let k = 1; k < fwdCount; k++) {
    const idx = (index + k) % n
    const w = 0.5 * (1 + Math.cos((Math.PI * k) / fwdCount))
    out[idx] = { x: clamp(orig[idx].x + dx * w, 0, W), y: clamp(orig[idx].y + dy * w, 0, H) }
  }
  return out
}

// Ближайшее ребро замкнутого многоугольника к точке p и проекция p на это ребро
function nearestEdge(points: Pt[], p: Pt): { index: number; dist: number; proj: Pt } | null {
  if (points.length < 3) return null
  let best: { index: number; dist: number; proj: Pt } | null = null
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-6) continue
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0.05, 0.95)
    const proj = { x: a.x + t * dx, y: a.y + t * dy }
    const d = Math.hypot(p.x - proj.x, p.y - proj.y)
    if (!best || d < best.dist) best = { index: i, dist: d, proj }
  }
  return best
}

// Доуплотняем рёбра длиннее maxLen внутри зоны влияния кисти, чтобы край гнулся мягко
function subdivideNear(points: Pt[], center: Pt, radius: number, maxLen: number): Pt[] {
  const out: Pt[] = []
  const reach = radius * 1.35
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    out.push(a)
    const segLen = Math.hypot(b.x - a.x, b.y - a.y)
    if (segLen > maxLen && (Math.hypot(a.x - center.x, a.y - center.y) < reach || Math.hypot(b.x - center.x, b.y - center.y) < reach)) {
      const steps = Math.min(16, Math.ceil(segLen / maxLen))
      for (let t = 1; t < steps; t++) {
        out.push({ x: a.x + ((b.x - a.x) * t) / steps, y: a.y + ((b.y - a.y) * t) / steps })
      }
    }
  }
  return out
}

// Плавное смещение участка границы кистью: косинусное затухание cos²(π·d/(2R))
function brushDeform(points: Pt[], center: Pt, dx: number, dy: number, radius: number, W: number, H: number): Pt[] {
  const dense = subdivideNear(points, center, radius, Math.max(4, radius / 3))
  return dense.map((p) => {
    const d = Math.hypot(p.x - center.x, p.y - center.y)
    if (d >= radius) return p
    const w = Math.cos((Math.PI * d) / (2 * radius)) ** 2
    return { x: clamp(p.x + dx * w, 0, W), y: clamp(p.y + dy * w, 0, H) }
  })
}

export default function ImageStage({
  photo,
  tool,
  zoom,
  norm,
  busy,
  markerDraft,
  draft,
  selectedId,
  addMode = false,
  brushRadiusPx = null,
  ruler,
  onDragStart,
  onMarkerChange,
  onMarkerPoint,
  onSegmentChange,
  onSegmentLength,
  onRulerToSegment,
  onMovePoint,
  onInsertPoint,
  onDeletePoint,
  onDraftPoint,
  onCloseDraft,
  onWand,
  onSelectArea,
  onRuler,
  onZoom,
  overlay,
}: Props) {
  const { width: W, height: H, marker, segment } = photo
  const refType = photo.server?.calibration?.reference
  const showSquare = tool === 'marker' || (refType !== 'grid' && refType !== 'frame')
  const showSegment = tool === 'segment' || refType !== 'preset'
  const [boxStart, setBoxStart] = useState<Pt | null>(null)
  const markerMm = segment ? Math.min(segment.mm, MARKER_MM) : (photo.markerSizeMm ?? MARKER_MM)
  const frameRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<Drag | null>(null)
  const pan = useRef<Pan | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [center, setCenter] = useState<Pt>({ x: W / 2, y: H / 2 })
  const [mouse, setMouse] = useState<Pt | null>(null)
  const [dragging, setDragging] = useState(false)
  const [panning, setPanning] = useState(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const [touch, setTouch] = useState(false)
  const mobile = useMobile()
  const hit = mobile ? 22 : 14

  useEffect(() => {
    const el = frameRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Пробел + ЛКМ: удобное панорамирование увеличенного фото при любом инструменте (особенно на тачпаде)
  useEffect(() => {
    const isInput = (el: EventTarget | null) =>
      !!(el as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isInput(e.target)) {
        if (zoom > 1) e.preventDefault()
        setSpaceDown(true)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false)
    }
    const onBlur = () => setSpaceDown(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [zoom])

  const padX = mobile ? PAD_MOBILE : PAD_X
  const padY = mobile ? PAD_MOBILE : PAD_Y
  const fitOf = (w: number, h: number) => Math.max(0.001, Math.min((size.w - 2 * padX) / w, (size.h - 2 * padY) / h))
  const base = norm ? Math.min(...norm.list.map((n) => fitOf(n.width, n.height) * n.ppm)) / norm.ppm : fitOf(W, H)
  const s = base * zoom
  const k = 1 / s

  const hx = size.w / 2 / s
  const hy = size.h / 2 / s
  const cx = W <= 2 * hx ? W / 2 : clamp(center.x, hx, W - hx)
  const cy = H <= 2 * hy ? H / 2 : clamp(center.y, hy, H - hy)
  const left = size.w / 2 - cx * s
  const top = size.h / 2 - cy * s

  const view = useRef({ s, base, cx, cy, zoom, w: size.w, h: size.h, onZoom })
  useLayoutEffect(() => {
    view.current = { s, base, cx, cy, zoom, w: size.w, h: size.h, onZoom }
  })
  useEffect(() => {
    const el = frameRef.current
    if (!el) return
    const frame: HTMLDivElement = el
    function onWheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const v = view.current
      const next = clamp(v.zoom * Math.exp(-e.deltaY * 0.0025), 1, MAX_ZOOM)
      if (next === v.zoom) return
      const r = frame.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      const px = v.cx + (mx - v.w / 2) / v.s
      const py = v.cy + (my - v.h / 2) / v.s
      const s2 = v.base * next
      setCenter({ x: px - (mx - v.w / 2) / s2, y: py - (my - v.h / 2) / s2 })
      v.onZoom(next)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const touches = useRef(new Map<number, Pt>())
  const pinch = useRef<{ d0: number; z0: number; px: number; py: number } | null>(null)
  const locked = useRef(false)

  function fingers() {
    const [a, b] = [...touches.current.values()]
    const r = frameRef.current!.getBoundingClientRect()
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top }
  }

  function onTouchDown(e: ReactPointerEvent) {
    if (!mobile || e.pointerType !== 'touch') return
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.current.size < 2) return
    e.stopPropagation()
    if (pinch.current) return
    const d = drag.current
    drag.current = null
    pan.current = null
    setDragging(false)
    setPanning(false)
    setMouse(null)
    if (d?.kind === 'ruler') onRuler(null)
    locked.current = true
    const v = view.current
    const { d: dist, mx, my } = fingers()
    pinch.current = { d0: Math.max(dist, 1), z0: v.zoom, px: v.cx + (mx - v.w / 2) / v.s, py: v.cy + (my - v.h / 2) / v.s }
  }

  function onTouchMove(e: ReactPointerEvent) {
    if (!touches.current.has(e.pointerId)) return
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (!locked.current) return
    e.stopPropagation()
    const p = pinch.current
    if (!p || touches.current.size < 2) return
    const v = view.current
    const { d, mx, my } = fingers()
    const next = clamp((p.z0 * d) / p.d0, 1, MAX_ZOOM)
    const s2 = v.base * next
    setCenter({ x: p.px - (mx - v.w / 2) / s2, y: p.py - (my - v.h / 2) / s2 })
    if (next !== v.zoom) v.onZoom(next)
  }

  function onTouchUp(e: ReactPointerEvent) {
    if (!touches.current.delete(e.pointerId)) return
    if (touches.current.size < 2) pinch.current = null
    if (locked.current) e.stopPropagation()
    if (!touches.current.size) locked.current = false
  }

  function toImage(e: { clientX: number; clientY: number }): Pt {
    const ctm = svgRef.current?.getScreenCTM()
    if (!ctm) return { x: 0, y: 0 }
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse())
    return { x: clamp(p.x, 0, W), y: clamp(p.y, 0, H) }
  }

  function capture(el: Element | null, pointerId: number) {
    try {
      el?.setPointerCapture(pointerId)
    } catch {
      // указатель уже отпущен
    }
  }

  function start(e: ReactPointerEvent, d: Drag) {
    e.stopPropagation()
    capture(svgRef.current, e.pointerId)
    drag.current = d
    setDragging(true)
  }

  function grab(e: ReactPointerEvent, d: Drag) {
    if (e.button > 0 || busy || spaceDown) return
    setTouch(e.pointerType !== 'mouse')
    onDragStart()
    start(e, d)
  }

  // Лапка: правой/средней кнопкой, Пробелом + ЛКМ, или ЛКМ без выбранного инструмента
  function onPanDown(e: ReactPointerEvent<HTMLDivElement>) {
    const allowLeft = e.button === 0 && (!tool || spaceDown)
    if (zoom <= 1 || (e.button === 0 && !allowLeft) || e.button > 2) return
    e.preventDefault()
    capture(e.currentTarget, e.pointerId)
    pan.current = { x: e.clientX, y: e.clientY, cx, cy }
    setPanning(true)
  }

  function onPanMove(e: ReactPointerEvent<HTMLDivElement>) {
    const p = pan.current
    if (p) setCenter({ x: p.cx - (e.clientX - p.x) / s, y: p.cy - (e.clientY - p.y) / s })
  }

  function onPanUp() {
    pan.current = null
    setPanning(false)
  }

  function onDown(e: ReactPointerEvent) {
    if (e.button > 0 || busy || spaceDown) return
    if (!tool) {
      // Клик по пустому фону без инструмента снимает выделение области
      if (selectedId) onSelectArea(null)
      return
    }
    const p = toImage(e)
    setTouch(e.pointerType !== 'mouse')
    setMouse(p)
    if ((tool === 'area' || tool === 'auto') && !draft.length && brushRadiusPx && selectedId) {
      const target = photo.areas.find((a) => a.id === selectedId && a.closed)
      if (target) {
        e.stopPropagation()
        onDragStart()
        const radImg = brushRadiusPx * k
        const deformed = brushDeform(target.points, p, 0, 0, radImg, W, H)
        onMovePoint(target.id, 0, deformed[0], deformed)
        start(e, { kind: 'brush', areaId: target.id, last: p, orig: deformed, current: deformed })
        return
      }
    }
    if (tool === 'marker') {
      e.stopPropagation()
      if (!marker || segment) {
        if (mobile && e.pointerType !== 'mouse') start(e, { kind: 'tap', x: e.clientX, y: e.clientY, shift: false, touch: true })
        else onMarkerPoint(p)
      }
    } else if (tool === 'ruler' || tool === 'segment') {
      onRuler({ a: p, b: p })
      start(e, { kind: 'ruler', a: p })
    } else {
      if (tool === 'auto') setBoxStart(p)
      start(e, { kind: 'tap', start: p, x: e.clientX, y: e.clientY, shift: e.shiftKey, touch: mobile && e.pointerType !== 'mouse' })
    }
  }

  function onMove(e: ReactPointerEvent) {
    const p = toImage(e)
    setMouse(p)
    const d = drag.current
    if (!d) return
    if (d.kind === 'corner' && marker) {
      const q = [...marker] as Quad
      q[d.index] = p
      if (isConvex(q) && Math.min(...sides(q)) >= 4) onMarkerChange(q)
    } else if (d.kind === 'marker') {
      const xs = d.orig.map((c) => c.x)
      const ys = d.orig.map((c) => c.y)
      const dx = clamp(p.x - d.start.x, -Math.min(...xs), W - Math.max(...xs))
      const dy = clamp(p.y - d.start.y, -Math.min(...ys), H - Math.max(...ys))
      onMarkerChange(d.orig.map((c) => ({ x: c.x + dx, y: c.y + dy })) as Quad)
    } else if (d.kind === 'segment' && segment) {
      const nextSeg = { ...segment, [d.end]: p }
      if (Math.hypot(nextSeg.b.x - nextSeg.a.x, nextSeg.b.y - nextSeg.a.y) >= 4) onSegmentChange(nextSeg)
    } else if (d.kind === 'point') {
      const nextPoints = smoothDragPoints(d.orig, d.index, d.prevIdx, d.nextIdx, p, W, H)
      onMovePoint(d.areaId, d.index, p, nextPoints)
    } else if (d.kind === 'brush' && brushRadiusPx) {
      const dx = p.x - d.last.x
      const dy = p.y - d.last.y
      if (Math.hypot(dx, dy) >= 0.5) {
        const nextPoints = brushDeform(d.current, d.last, dx, dy, brushRadiusPx * k, W, H)
        d.current = nextPoints
        d.last = p
        onMovePoint(d.areaId, 0, nextPoints[0], nextPoints)
      }
    } else if (d.kind === 'ruler') {
      onRuler({ a: d.a, b: p })
    }
  }

  function onUp(e: ReactPointerEvent) {
    const d = drag.current
    drag.current = null
    setDragging(false)
    setBoxStart(null)
    if (touch) setMouse(null)
    if (d?.kind === 'tap' && d.start && tool === 'auto' && Math.min(Math.abs(e.clientX - d.x), Math.abs(e.clientY - d.y)) >= 8) {
      onWand(d.start, d.shift, toImage(e))
      return
    }
    if (d?.kind === 'tap' && (d.touch || Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8)) {
      const p = toImage(e)
      if (tool === 'area') onDraftPoint(p)
      else if (tool === 'auto') onWand(p, d.shift)
      else if (tool === 'marker') onMarkerPoint(p)
    }
  }

  function onCancel() {
    drag.current = null
    setDragging(false)
    setBoxStart(null)
  }

  const selectable = !addMode && (!tool || (tool === 'area' && !draft.length))

  function shapes(u: number, interactive: boolean) {
    const glow = { filter: 'drop-shadow(0 0 5px rgba(81,112,255,.8))' }
    const box = tool === 'auto' && dragging && boxStart
    const last = draft[draft.length - 1]
    return (
      <>
        {box && mouse && <rect x={Math.min(box.x, mouse.x)} y={Math.min(box.y, mouse.y)}
          width={Math.abs(mouse.x-box.x)} height={Math.abs(mouse.y-box.y)} pointerEvents="none"
          fill="rgba(81,112,255,.1)" stroke="#5170ff" strokeWidth={2*u} strokeDasharray={6*u} />}
        {interactive && (tool === 'area' || tool === 'auto') && !draft.length && brushRadiusPx && selectedId && mouse && (
          <circle
            cx={mouse.x}
            cy={mouse.y}
            r={brushRadiusPx * u}
            fill="rgba(224,30,60,.10)"
            stroke="#fff"
            strokeOpacity={0.85}
            strokeWidth={1.5}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        )}
        {photo.areas.map((area) => {
          if (!area.closed) return null
          const selected = area.id === selectedId
          const fill = selected ? 'rgba(224,30,60,.20)' : 'rgba(224,30,60,.10)'
          return (
            <path
              key={area.id}
              fillRule="evenodd"
              d={outline(area)}
              fill={fill}
              stroke={RED}
              strokeWidth={selected ? 3 : 2}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className={interactive && selectable ? 'cursor-pointer' : undefined}
              pointerEvents={interactive && selectable ? 'all' : 'none'}
              onPointerDown={
                interactive
                  ? (e) => {
                      if (e.button > 0 || busy || spaceDown || (tool === 'auto' && (e.shiftKey || addMode))) return
                      e.stopPropagation()
                      // В режиме редактирования выбранной области клик рядом с ребром вставляет новую точку
                      if (tool === 'area' && !draft.length && selected && onInsertPoint) {
                        const p = toImage(e)
                        const edge = nearestEdge(area.points, p)
                        if (edge && edge.dist <= 9 * u) {
                          onInsertPoint(area.id, edge.index, edge.proj)
                          return
                        }
                      }
                      onSelectArea(area.id)
                    }
                  : undefined
              }
            />
          )
        })}

        {draft.length > 0 && (
          <g pointerEvents="none">
            <polyline
              points={toPoints(draft)}
              fill="none"
              stroke={RED}
              strokeWidth={2}
              strokeDasharray="7 5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            {mouse && tool === 'area' && last && (
              <line
                x1={last.x}
                y1={last.y}
                x2={mouse.x}
                y2={mouse.y}
                stroke={RED}
                strokeWidth={1.5}
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
        )}
        {draft.map((p, i) => {
          const closer = i === 0 && draft.length >= 3
          return (
            <g key={i}>
              <circle
                cx={p.x}
                cy={p.y}
                r={(closer ? 8 : 5) * u}
                fill={closer ? RED : '#04050F'}
                stroke={closer ? '#fff' : RED}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              {interactive && closer && (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={hit * u}
                  fill="transparent"
                  className="cursor-pointer"
                  onPointerDown={(e) => {
                    if (e.button > 0 || spaceDown) return
                    e.stopPropagation()
                    onCloseDraft()
                  }}
                />
              )}
            </g>
          )
        })}

        {segment && showSegment && (
          <SegmentShape
            seg={segment}
            u={u}
            glow={glow}
            handles={interactive && tool === 'segment'}
            hit={hit}
            onGrab={(end, e) => grab(e, { kind: 'segment', end: mobile ? (nearest([segment.a, segment.b], toImage(e)) ? 'b' : 'a') : end })}
          />
        )}
        {marker && showSquare && !segment && (
          <polygon
            points={toPoints(marker)}
            fill="transparent"
            stroke={BLUE}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            className="cursor-move"
            pointerEvents={interactive && tool === 'marker' && !spaceDown ? 'all' : 'none'}
            onPointerDown={interactive ? (e) => grab(e, { kind: 'marker', start: toImage(e), orig: marker }) : undefined}
          />
        )}
        {marker && !showSquare && !segment && (refType === 'grid' || refType === 'frame') && (
          <polygon
            points={toPoints(marker)}
            fill="rgba(81,112,255,.04)"
            stroke={BLUE}
            strokeOpacity={0.65}
            strokeWidth={1.5}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        )}
        {(segment || !showSquare ? markerDraft : (marker ?? markerDraft)).map((c, i) => (
          <g key={i}>
            <circle cx={c.x} cy={c.y} r={7 * u} fill={BLUE} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" style={glow} pointerEvents="none" />
            {interactive && marker && !segment && tool === 'marker' && !spaceDown && (
              <circle
                cx={c.x}
                cy={c.y}
                r={hit * u}
                fill="transparent"
                className="cursor-grab"
                onPointerDown={(e) => grab(e, { kind: 'corner', index: mobile ? nearest(marker, toImage(e)) : i })}
              />
            )}
          </g>
        ))}

        {interactive &&
          tool === 'area' &&
          !draft.length &&
          !brushRadiusPx &&
          !spaceDown &&
          photo.areas
            .filter((area) => area.id === selectedId)
            .map((area) => {
              const handles = sparse(area.points, (mobile ? 24 : 14) * u)
              return handles.map(({ p, i }, hIdx) => (
                <g key={`${area.id}-${i}`}>
                  <rect
                    x={p.x - 6 * u}
                    y={p.y - 6 * u}
                    width={12 * u}
                    height={12 * u}
                    fill="#04050F"
                    stroke={RED}
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={(mobile ? 22 : 10) * u}
                    fill="transparent"
                    className="cursor-move"
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      onDeletePoint?.(area.id, i)
                    }}
                    onPointerDown={(e) => {
                      const pickedH = mobile ? nearest(handles.map((h) => h.p), toImage(e)) : hIdx
                      const h = handles.length
                      const prevIdx = h >= 3 ? handles[(pickedH - 1 + h) % h].i : undefined
                      const nextIdx = h >= 3 ? handles[(pickedH + 1) % h].i : undefined
                      grab(e, { kind: 'point', areaId: area.id, index: handles[pickedH].i, orig: area.points, prevIdx, nextIdx })
                    }}
                  />
                </g>
              ))
            })}

        {interactive && ruler && (
          <g pointerEvents="none">
            <line
              x1={ruler.a.x}
              y1={ruler.a.y}
              x2={ruler.b.x}
              y2={ruler.b.y}
              stroke="#6495ED"
              strokeWidth={2}
              strokeDasharray="6 4"
              vectorEffect="non-scaling-stroke"
            />
            {[ruler.a, ruler.b].map((p, i) => (
              <circle key={i} cx={p.x} cy={p.y} r={5 * u} fill="#04050F" stroke="#6495ED" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            ))}
          </g>
        )}
      </>
    )
  }

  const ready = size.w > 0 && W > 0
  const cursor = panning
    ? 'grabbing'
    : spaceDown && zoom > 1
      ? 'grab'
      : !tool
        ? zoom > 1
          ? 'grab'
          : 'default'
        : tool === 'marker' && marker && !segment
          ? 'default'
          : 'crosshair'
  const showLens = ready && !!mouse && !!tool && !busy && !panning && !spaceDown && (!touch || dragging)

  // Подпись линейки: автоматические единицы (нм / мкм / мм / см) с учётом перспективы, без эталона — пиксели
  let rulerText = ''
  if (ruler) {
    const px = Math.hypot(ruler.b.x - ruler.a.x, ruler.b.y - ruler.a.y)
    if (marker) {
      const mm = perimeterMm([ruler.a, ruler.b], marker, markerMm) / 2
      rulerText = mm >= 10 && mm < 1000 ? `${formatLengthMm(mm)} (${fmt(mm / 10, 2)} см)` : formatLengthMm(mm)
    } else {
      rulerText = `${Math.round(px)} px`
    }
  }

  return (
    <StageFrame ref={frameRef}>
      <div
        className="absolute inset-0"
        style={{ cursor, touchAction: mobile ? 'none' : undefined }}
        onPointerDownCapture={onTouchDown}
        onPointerMoveCapture={onTouchMove}
        onPointerUpCapture={onTouchUp}
        onPointerCancelCapture={onTouchUp}
        onPointerDown={onPanDown}
        onPointerMove={onPanMove}
        onPointerUp={onPanUp}
        onPointerCancel={onPanUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        {ready && (
          <div className="absolute shadow-[0_20px_60px_rgba(0,0,0,.6)]" style={{ left, top, width: W * s, height: H * s }}>
            <img
              src={photo.url}
              alt={photo.name}
              draggable={false}
              className={cn('absolute inset-0 size-full bg-lab-paper select-none', mobile && '[-webkit-touch-callout:none]')}
            />
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              className="absolute inset-0 size-full overflow-visible"
              style={{ cursor, touchAction: mobile || tool ? 'none' : 'pan-y pinch-zoom' }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onCancel}
              onPointerLeave={() => !dragging && setMouse(null)}
            >
              {shapes(k, true)}
            </svg>
            {busy && <Scan />}
          </div>
        )}
      </div>

      {ready && ruler && tool === 'ruler' && rulerText && Math.hypot(ruler.b.x - ruler.a.x, ruler.b.y - ruler.a.y) > 0 && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-[140%] bg-lab-blue px-2.5 py-1 font-mono text-xs font-semibold whitespace-nowrap text-white shadow-[0_0_14px_rgba(81,112,255,.6)]"
          style={{
            left: clamp(left + ((ruler.a.x + ruler.b.x) / 2) * s, 84, Math.max(84, size.w - 84)),
            top: clamp(top + ((ruler.a.y + ruler.b.y) / 2) * s, 44, Math.max(44, size.h - 12)),
          }}
        >
          {rulerText}
        </div>
      )}

      {ready && ruler && tool === 'segment' && !dragging && Math.hypot(ruler.b.x - ruler.a.x, ruler.b.y - ruler.a.y) >= 4 && (
        <MmForm
          key={`${ruler.a.x},${ruler.a.y},${ruler.b.x},${ruler.b.y}`}
          left={left + ((ruler.a.x + ruler.b.x) / 2) * s}
          top={top + ((ruler.a.y + ruler.b.y) / 2) * s}
          bounds={size}
          button="OK"
          title="Длина этой линии в мм (например, 50 мм по шкале линейки на фото) — она станет эталоном"
          onSubmit={onRulerToSegment}
          onCancel={() => onRuler(null)}
        />
      )}

      {ready && segment && showSegment && !dragging && !ruler && (
        tool === 'segment' ? (
          <MmForm
            key={segment.mm}
            left={left + ((segment.a.x + segment.b.x) / 2) * s}
            top={top + ((segment.a.y + segment.b.y) / 2) * s}
            bounds={size}
            value={segment.mm}
            button="OK"
            title="Длина эталона-отрезка, мм"
            onSubmit={onSegmentLength}
          />
        ) : (
          <div
            className="pointer-events-none absolute -translate-x-1/2 border border-lab-blue bg-lab-bg/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold whitespace-nowrap text-white"
            style={{
              left: clamp(left + ((segment.a.x + segment.b.x) / 2) * s, 72, Math.max(72, size.w - 72)),
              top: clamp(top + ((segment.a.y + segment.b.y) / 2) * s + 10, 8, Math.max(8, size.h - 32)),
            }}
          >
            ЭТАЛОН {formatLengthMm(segment.mm)}
          </div>
        )
      )}

      {ready && marker && !segment && !showSquare && (refType === 'grid' || refType === 'frame') && !dragging && !tool && (() => {
        const cxm = (marker[0].x + marker[1].x + marker[2].x + marker[3].x) / 4
        const maxY = Math.max(marker[0].y, marker[1].y, marker[2].y, marker[3].y)
        const sideLabel = refType === 'frame'
          ? `РАМКА ${photo.server?.calibration?.paper ?? ''}`.trim()
          : `${formatLengthMm(markerMm)} × ${formatLengthMm(markerMm)}`
        return (
          <div
            className="pointer-events-none absolute -translate-x-1/2 border border-lab-blue/65 bg-lab-bg/85 px-1.5 py-0.5 font-mono text-[10px] font-medium whitespace-nowrap text-[#B8CCFF]"
            style={{
              left: clamp(left + cxm * s, 68, Math.max(68, size.w - 68)),
              top: clamp(top + maxY * s + 6, 8, Math.max(8, size.h - 28)),
            }}
          >
            {sideLabel}
          </div>
        )
      })()}

      {showLens && mouse && <Lens photo={photo} point={mouse} s={s} left={left} top={top} size={size} shapes={shapes} finger={mobile && touch} />}

      {ready && zoom > 1 && <Minimap photo={photo} view={{ x0: cx - hx, x1: cx + hx, y0: cy - hy, y1: cy + hy }} onCenter={setCenter} />}
      {overlay}
    </StageFrame>
  )
}

function SegmentShape({ seg, u, glow, handles, hit, onGrab }: {
  seg: Segment
  u: number
  glow: CSSProperties
  handles: boolean
  hit: number
  onGrab: (end: 'a' | 'b', e: ReactPointerEvent) => void
}) {
  const len = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y) || 1
  const nx = (-(seg.b.y - seg.a.y) / len) * 8 * u
  const ny = ((seg.b.x - seg.a.x) / len) * 8 * u
  return (
    <g>
      <line x1={seg.a.x} y1={seg.a.y} x2={seg.b.x} y2={seg.b.y} stroke={BLUE} strokeWidth={2} vectorEffect="non-scaling-stroke" style={glow} pointerEvents="none" />
      {(['a', 'b'] as const).map((end) => {
        const p = seg[end]
        return (
          <g key={end}>
            <line x1={p.x - nx} y1={p.y - ny} x2={p.x + nx} y2={p.y + ny} stroke={BLUE} strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />
            <circle cx={p.x} cy={p.y} r={4 * u} fill={BLUE} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
            {handles && (
              <circle cx={p.x} cy={p.y} r={hit * u} fill="transparent" className="cursor-grab" onPointerDown={(e) => onGrab(end, e)} />
            )}
          </g>
        )
      })}
    </g>
  )
}

function MmForm({ left, top, bounds, value, button, title, onSubmit, onCancel }: {
  left: number
  top: number
  bounds: { w: number; h: number }
  value?: number
  button: string
  title: string
  onSubmit: (mm: number) => void
  onCancel?: () => void
}) {
  const [unit, setUnit] = useState(displayUnit(value))
  const [text, setText] = useState(value ? String(value / units[unit]).replace('.', ',') : '')
  const mm = Number(text.replace(',', '.').trim()) * units[unit]
  const ok = text.trim() !== '' && Number.isFinite(mm) && mm >= 1e-9 && mm <= 10000
  const above = top > bounds.h - 64
  const clampedLeft = clamp(left, 108, Math.max(108, bounds.w - 108))
  const clampedTop = above ? clamp(top - 48, 8, Math.max(8, bounds.h - 46)) : clamp(top + 10, 8, Math.max(8, bounds.h - 46))

  function submit(e: FormEvent) {
    e.preventDefault()
    if (ok) onSubmit(mm)
  }

  return (
    <form
      onSubmit={submit}
      onPointerDown={(e) => e.stopPropagation()}
      title={title}
      className="absolute z-20 flex -translate-x-1/2 items-center gap-1 border border-lab-blue bg-lab-bg/95 p-1 font-mono text-xs font-medium text-lab-text shadow-[0_0_16px_rgba(81,112,255,.5)]"
      style={{ left: clampedLeft, top: clampedTop }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        inputMode="decimal"
        placeholder="длина"
        aria-label={`Длина отрезка, ${unit}`}
        autoFocus={!value}
        className="h-7 w-16 border border-lab-sky/40 bg-transparent px-1.5 text-white outline-none placeholder:text-lab-text/40 focus:border-lab-blue"
      />
      <select className="h-7 bg-lab-bg text-lab-text" aria-label="Единицы отрезка"
        value={unit} onChange={(e) => setUnit(e.target.value as keyof typeof units)}>
        {Object.keys(units).map(u => <option key={u}>{u}</option>)}
      </select>
      {ok && mm >= 10 && <span className="hidden pr-1 text-[10.5px] text-lab-text/50 sm:inline">({fmt(mm / 10, 1)} см)</span>}
      <button
        type="submit"
        disabled={!ok}
        className="h-7 bg-lab-blue px-2.5 font-semibold tracking-[.08em] text-white disabled:opacity-40"
      >
        {button}
      </button>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          aria-label="Отменить отрезок"
          title="Отменить (Esc)"
          className="flex size-7 items-center justify-center border border-lab-sky/25 text-lab-text/70 hover:border-lab-red/60 hover:text-white"
        >
          <X className="size-3.5" />
        </button>
      )}
    </form>
  )
}

type LensProps = {
  photo: Photo
  point: Pt
  s: number
  left: number
  top: number
  size: { w: number; h: number }
  shapes: (u: number, interactive: boolean) => ReactNode
  finger?: boolean
}

function Lens({ photo, point, s, left, top, size, shapes, finger }: LensProps) {
  const L = s * LENS_ZOOM
  const sx = left + point.x * s
  const sy = top + point.y * s
  let lensL = sx + 24 + LENS > size.w ? sx - LENS - 24 : sx + 24
  let lensT = sy - LENS - 24 < 0 ? sy + 24 : sy - LENS - 24
  if (finger) {
    const above = sy - LENS - 48
    if (above >= 0) {
      lensT = above
      lensL = clamp(sx - LENS / 2, 4, size.w - LENS - 4)
    } else {
      lensT = clamp(sy - LENS / 2, 4, size.h - LENS - 4)
      lensL = sx > size.w / 2 ? sx - LENS - 48 : sx + 48
    }
  }
  return (
    <div
      className="pointer-events-none absolute z-10 size-40 overflow-hidden rounded-full border-2 border-lab-blue bg-black shadow-[0_0_0_4px_rgba(4,5,15,.85),0_0_30px_rgba(81,112,255,.6)]"
      style={{ left: lensL, top: lensT }}
    >
      <div
        className="absolute"
        style={{ left: LENS / 2 - point.x * L, top: LENS / 2 - point.y * L, width: photo.width * L, height: photo.height * L }}
      >
        <img src={photo.url} alt="" className="absolute inset-0 size-full bg-lab-paper" />
        <svg viewBox={`0 0 ${photo.width} ${photo.height}`} className="absolute inset-0 size-full overflow-visible">
          {shapes(1 / L, false)}
        </svg>
      </div>
      <div className="absolute top-14 left-[79px] h-12 w-0.5 bg-lab-blue" />
      <div className="absolute top-[79px] left-14 h-0.5 w-12 bg-lab-blue" />
      <div className="absolute inset-x-0 bottom-3 text-center font-mono text-[10px] font-semibold text-white [text-shadow:0_0_4px_#000]">
        ×3
      </div>
    </div>
  )
}

function Minimap({ photo, view, onCenter }: { photo: Photo; view: { x0: number; x1: number; y0: number; y1: number }; onCenter: (p: Pt) => void }) {
  const { width: W, height: H } = photo
  const m = Math.min(144 / W, 96 / H)
  const ox = (144 - W * m) / 2
  const oy = (96 - H * m) / 2
  const x0 = clamp(view.x0, 0, W)
  const x1 = clamp(view.x1, 0, W)
  const y0 = clamp(view.y0, 0, H)
  const y1 = clamp(view.y1, 0, H)
  const pressed = useRef(false)

  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    onCenter({ x: (e.clientX - r.left - ox) / m, y: (e.clientY - r.top - oy) / m })
  }

  return (
    <div className="absolute right-4 bottom-4 z-10 h-[100px] w-[148px] border border-lab-blue/50 bg-lab-bg p-[2px]">
      <div
        className="relative h-24 w-36 cursor-pointer touch-none overflow-hidden"
        onPointerDown={(e) => {
          pressed.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          move(e)
        }}
        onPointerMove={(e) => pressed.current && move(e)}
        onPointerUp={() => (pressed.current = false)}
        onPointerCancel={() => (pressed.current = false)}
      >
        <img src={photo.url} alt="" draggable={false} className="absolute" style={{ left: ox, top: oy, width: W * m, height: H * m }} />
        <div
          className="absolute border-2 border-lab-blue bg-lab-blue/15"
          style={{ left: ox + x0 * m, top: oy + y0 * m, width: (x1 - x0) * m, height: (y1 - y0) * m }}
        />
      </div>
    </div>
  )
}
