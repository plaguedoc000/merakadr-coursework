import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, ArrowRight, FileSpreadsheet, Images, TrendingDown } from 'lucide-react'
import Workspace, { StageFrame, StageTitle } from '@/components/Workspace'
import { roundedAreaChange } from '@/lib/areaComparison'
import { fmt, pickScaleBar } from '@/lib/format'
import { outline, scaleOf, totalsOf } from '@/lib/measure'
import type { Photo } from '@/lib/types'
import { cn } from '@/lib/utils'

type Props = {
  photos: Photo[]
  canCompare: boolean
  onMove?: (index: number, dir: -1 | 1) => void
  onSaveCsv?: () => void
  onSaveXlsx?: () => void
  onSaveFiles?: () => void
}

const GAP = 12 // между фото по горизонтали и между строками
const PAD = 12 // поле вокруг фото внутри окна сравнения
const CAPTION = 72 // имя файла + площадь + процент на отдельных строках
const MIN_W = 148 // минимальная ширина карточки для читаемого имени, площади и процента
const MAX_UP = 2 // крупнее чем вдвое фото не растягиваем — станет мыльным
const EASE = 'duration-900 ease-[cubic-bezier(.6,0,.2,1)]'
const DURATION = 900
const CURVE = 'cubic-bezier(.6,0,.2,1)' // та же кривая, что в EASE

function curve(x: number) {
  const [x1, y1, x2, y2] = [0.6, 0, 0.2, 1]
  const at = (t: number, a: number, b: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
  let lo = 0
  let hi = 1
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2
    if (at(mid, x1, x2) < x) lo = mid
    else hi = mid
  }
  return at((lo + hi) / 2, y1, y2)
}

type Size = { w: number; h: number }
type Box = { x: number; y: number; w: number; h: number }

const layoutBox = (el: HTMLElement): Box => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight })
const sameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

function fitScale(sizes: Size[], cw: number, ch: number, maxK: number) {
  const fits = (k: number) => {
    let rowW = 0
    let rowH = 0
    let total = 0
    for (const s of sizes) {
      const w = Math.max(s.w * k, MIN_W)
      if (w > cw) return false
      if (rowW && rowW + GAP + w > cw) {
        total += rowH + GAP
        rowW = 0
        rowH = 0
      }
      rowW += (rowW ? GAP : 0) + w
      rowH = Math.max(rowH, s.h * k + CAPTION)
    }
    return total + rowH <= ch
  }
  let k = maxK
  while (k > 1e-4 && !fits(k)) k *= 0.97
  if (k === maxK) return k
  if (k <= 1e-4) return Math.min(maxK, ...sizes.map((s) => Math.min(cw / s.w, Math.max(ch - CAPTION, 120) / s.h)))
  let lo = k
  let hi = k / 0.97
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return lo
}

// Режим «Сравнение»: выбранные фото рядом без пустой левой панели инструментов.
// «Один масштаб» — одинаково мм/px экрана; «Как снято» — исходный масштаб каждого фото.
export default function CompareView({ photos, canCompare, onMove, onSaveCsv, onSaveXlsx, onSaveFiles }: Props) {
  const [norm, setNorm] = useState(true)
  const [showChart, setShowChart] = useState(true)
  const boxRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })

  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const items = photos.map((p) => ({ p, ppm: scaleOf(p)!.ppm }))
  const cw = Math.max(0, box.w - 2 * PAD - 4)
  const ch = Math.max(0, box.h - 2 * PAD - 4)
  const sizes = items.map(({ p, ppm }) => (norm ? { w: p.width / ppm, h: p.height / ppm } : { w: p.width, h: p.height }))
  const maxK = norm ? MAX_UP * Math.min(...items.map((i) => i.ppm)) : MAX_UP
  const k = items.length && cw > 0 && ch > 0 ? fitScale(sizes, cw, ch, maxK) : 0
  const bar = k > 0 ? pickScaleBar(k) : { mm: 10, label: '1 см', px: 0 }
  const cm = bar.px
  const cell = norm && k ? Math.max(16, bar.px) : 24
  const scaleShown = norm && items.length > 0 && k > 0

  const capRef = useRef<HTMLDivElement>(null)
  const [capFits, setCapFits] = useState(true)
  const cmRounded = Math.round(cm)
  useLayoutEffect(() => {
    const el = capRef.current
    if (!el) return
    const check = () => setCapFits(el.scrollWidth <= el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [scaleShown, cmRounded])

  const areas = items.map(({ p }) => totalsOf(p).mm2)
  const base = areas[0]

  const cards = items.map(({ p, ppm }, n) => {
    const s = norm ? k / ppm : k
    const area = areas[n]
    const change = n > 0 && base > 0 ? roundedAreaChange(base, area) : null
    let delta = n === 0 ? 'база' : '—'
    let deltaColor = 'rgba(232,236,250,.65)'
    if (change !== null) {
      if (change) {
        delta = `${change < 0 ? '−' : '+'}${fmt(Math.abs(change))}%`
        deltaColor = change < 0 ? '#97B8FF' : '#FF8797'
      } else {
        delta = area === base ? '0%' : '≈0%'
      }
    }
    const stroke = s > 0 ? 2 / s : 2
    const cardBar = pickScaleBar(ppm * s)
    return { p, s, w: Math.floor(p.width * s), h: Math.floor(p.height * s), px: Math.round(cardBar.px), barLabel: cardBar.label, area, change, delta, deltaColor, n, stroke }
  })

  const moving = useRef(new Map<string, HTMLDivElement>())
  const placed = useRef(new Map<string, Box>())
  const animKey = `${norm}|${cards.map((c) => c.p.id).join(',')}`
  const lastAnimKey = useRef(animKey)
  const track = (key: string) => (el: HTMLDivElement | null) => {
    if (el) moving.current.set(key, el)
    else moving.current.delete(key)
  }
  useLayoutEffect(() => {
    const animate = lastAnimKey.current !== animKey && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    lastAnimKey.current = animKey
    const alive = new Set<string>()
    for (const [key, el] of moving.current) {
      alive.add(key)
      const now = layoutBox(el)
      const before = placed.current.get(key)
      placed.current.set(key, now)
      if (!before) {
        if (animate) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, easing: 'ease-out' })
        continue
      }
      if (sameBox(before, now)) continue
      const current = getComputedStyle(el).transform
      const m = new DOMMatrixReadOnly(current === 'none' ? undefined : current)
      for (const running of el.getAnimations({ subtree: true })) running.cancel()
      if (!animate || !now.w || !now.h) continue
      const from = key.endsWith(':frame') ? (before.w * m.a) / now.w : 1
      el.animate([{ transform: `translate(${before.x + m.e - now.x}px, ${before.y + m.f - now.y}px) scale(${from})` }, { transform: 'none' }], {
        duration: DURATION,
        easing: CURVE,
      })
      if (Math.abs(from - 1) < 0.02) continue
      const steps = Array.from({ length: 31 }, (_, i) => i / 30)
      for (const keep of el.querySelectorAll<HTMLElement>('[data-keep-size]')) {
        keep.animate(
          steps.map((t) => ({ offset: t, transform: `scale(${1 / (from + (1 - from) * curve(t))})` })),
          { duration: DURATION, easing: 'linear' },
        )
      }
      if (Math.abs(from - 1) > 0.15) {
        el.querySelector('svg')?.animate(
          [
            { opacity: 0, offset: 0 },
            { opacity: 0, offset: 0.6 },
            { opacity: 1, offset: 1 },
          ],
          { duration: DURATION },
        )
      }
    }
    for (const key of placed.current.keys()) if (!alive.has(key)) placed.current.delete(key)
  })

  return (
    <Workspace hideRail>
      <StageTitle name={`Масштабирование · выбрано ${photos.length}`} />
      <StageFrame className="h-[80svh] lg:h-auto lg:min-h-0 lg:flex-1">
        <div className="absolute inset-0 z-[1] flex flex-col gap-3 bg-[#070918] px-3 py-3 lg:gap-3.5 lg:px-[22px] lg:py-[18px]">
          <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-nowrap lg:gap-4">
            <div className="flex h-7 shrink-0 items-center font-display text-sm font-semibold tracking-[.12em] whitespace-nowrap xl:text-[15px]">
              СРАВНЕНИЕ ПО МАСШТАБУ
            </div>

            <div className="flex max-w-full min-w-0 flex-1 items-center gap-3 lg:gap-4">
              <div className="flex shrink-0 border border-lab-sky/45 font-mono text-[10px] font-semibold tracking-[.1em]">
                <button
                  type="button"
                  onClick={() => setNorm(false)}
                  aria-pressed={!norm}
                  className={cn('flex h-7 items-center px-2.5 transition-colors', norm ? 'text-lab-text/70 hover:text-white' : 'bg-lab-blue text-white')}
                >
                  КАК СНЯТО
                </button>
                <button
                  type="button"
                  onClick={() => setNorm(true)}
                  aria-pressed={norm}
                  className={cn('flex h-7 items-center px-2.5 transition-colors', norm ? 'bg-lab-blue text-white' : 'text-lab-text/70 hover:text-white')}
                >
                  ОДИН МАСШТАБ
                </button>
              </div>

              {scaleShown && (
                <div ref={capRef} className="flex h-7 min-w-0 flex-1 items-center overflow-hidden">
                  <div
                    aria-hidden={!capFits}
                    className={cn('flex shrink-0 items-center gap-2.5 font-mono text-xs font-medium whitespace-nowrap text-lab-text/75', !capFits && 'invisible')}
                  >
                    <div className={cn('h-2 shrink-0 border-2 border-t-0 border-lab-sky transition-[width]', EASE)} style={{ width: Math.min(cm, 160) }} />{bar.label} = {Math.round(cm)} px
                  </div>
                </div>
              )}
            </div>

            {photos.length >= 2 && (onSaveXlsx || onSaveCsv || onSaveFiles) && (
              <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[.06em]">
                {photos.some((p) => areas[photos.indexOf(p)] > 0) && (
                  <button
                    type="button"
                    aria-pressed={showChart}
                    onClick={() => setShowChart((v) => !v)}
                    title="Показать или скрыть график динамики площади"
                    className={cn(
                      'flex h-7 items-center gap-1.5 border px-2.5 transition-colors',
                      showChart
                        ? 'border-lab-blue bg-lab-blue/25 text-white'
                        : 'border-lab-sky/40 bg-transparent text-lab-text hover:border-lab-sky hover:text-white',
                    )}
                  >
                    <TrendingDown className="size-3.5 text-lab-sky" aria-hidden="true" />
                    ДИНАМИКА
                  </button>
                )}
                {onSaveXlsx && (
                  <button
                    type="button"
                    onClick={onSaveXlsx}
                    title="Выгрузить отчёт Excel (.xlsx) с графиком и аудитом валидации"
                    className="flex h-7 items-center gap-1.5 border border-lab-blue bg-lab-blue/22 px-2.5 text-white transition-colors hover:bg-lab-blue/35"
                  >
                    <FileSpreadsheet className="size-3.5 text-lab-sky" aria-hidden="true" />
                    EXCEL
                  </button>
                )}
                {onSaveCsv && (
                  <button
                    type="button"
                    onClick={onSaveCsv}
                    title="Выгрузить таблицу CSV по выбранным кадрам"
                    className="flex h-7 items-center gap-1.5 border border-lab-sky/40 bg-lab-blue/10 px-2.5 text-lab-text transition-colors hover:border-lab-sky hover:bg-lab-blue/20 hover:text-white"
                  >
                    <FileSpreadsheet className="size-3.5 text-lab-sky" aria-hidden="true" />
                    CSV
                  </button>
                )}
                {onSaveFiles && (
                  <button
                    type="button"
                    onClick={onSaveFiles}
                    title="Сохранить выбранные кадры в едином масштабе"
                    className="flex h-7 items-center gap-1.5 border border-lab-red/55 bg-lab-red/12 px-2.5 text-white transition-colors hover:bg-lab-red/25"
                  >
                    <Images className="size-3.5 text-lab-red" aria-hidden="true" />
                    ФОТО
                  </button>
                )}
              </div>
            )}
          </div>

          {(() => {
            const ppms = items.map((i) => i.ppm)
            const hasPreset = items.some((i) => i.p.server?.calibration?.reference === 'preset')
            const ratio = ppms.length >= 2 && Math.min(...ppms) > 0 ? Math.max(...ppms) / Math.min(...ppms) : 1
            if (!hasPreset || ratio <= 1.1) return null
            return (
              <div className="flex shrink-0 items-center gap-2 border border-lab-warn/55 bg-lab-warn/10 px-3 py-1.5 font-mono text-[11px] text-lab-warn">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  В сравнении есть глобальный пресет масштаба (разброс масштаба {fmt(ratio, 2)}×). Убедитесь, что высота камеры одинакова.
                </span>
              </div>
            )
          })()}

          {showChart && cards.length >= 2 && cards.some((c) => c.area > 0) && (
            <DynamicsChart cards={cards} />
          )}

          <div
            ref={boxRef}
            className="relative min-h-0 flex-1 overflow-auto border border-lab-sky/20"
            style={{
              backgroundImage:
                'linear-gradient(rgba(100,149,237,.12) 1px,transparent 1px),linear-gradient(90deg,rgba(100,149,237,.12) 1px,transparent 1px)',
              backgroundSize: `${cell}px ${cell}px`,
            }}
          >
            {cards.length ? (
              <div className="flex min-h-full flex-wrap content-center items-end justify-center" style={{ gap: GAP, padding: PAD }}>
                {cards.map((c) => (
                  <div key={c.p.id} className="flex flex-col items-center gap-1.5" style={{ width: Math.max(c.w, MIN_W) }}>
                    <div
                      ref={track(`${c.p.id}:frame`)}
                      className="relative origin-top-left overflow-hidden shadow-[0_12px_40px_rgba(0,0,0,.6)] outline outline-lab-sky/40"
                      style={{ width: c.w, height: c.h }}
                    >
                      <div className="absolute top-0 left-0 origin-top-left" style={{ width: c.p.width, height: c.p.height, transform: `scale(${c.s})` }}>
                        <img src={c.p.url} alt={c.p.name} draggable={false} className="absolute inset-0 size-full bg-lab-paper" />
                        <svg viewBox={`0 0 ${c.p.width} ${c.p.height}`} className="absolute inset-0 size-full">
                          {c.p.areas
                            .filter((a) => a.closed)
                            .map((a) => (
                              <path
                                key={a.id}
                                fillRule="evenodd"
                                d={outline(a)}
                                fill="rgba(224,30,60,.22)"
                                stroke="#E01E3C"
                                strokeWidth={c.stroke}
                                strokeLinejoin="round"
                              />
                            ))}
                          {!["grid","frame","preset"].includes(c.p.server?.calibration?.reference ?? "") && (c.p.segment ? (
                            <line
                              x1={c.p.segment.a.x}
                              y1={c.p.segment.a.y}
                              x2={c.p.segment.b.x}
                              y2={c.p.segment.b.y}
                              stroke="#5170FF"
                              strokeWidth={c.stroke}
                            />
                          ) : (
                            c.p.marker && (
                              <polygon
                                points={c.p.marker.map((q) => `${q.x},${q.y}`).join(' ')}
                                fill="none"
                                stroke="#5170FF"
                                strokeWidth={c.stroke}
                              />
                            )
                          ))}
                        </svg>
                      </div>

                      {!norm && (
                        <span data-keep-size className="absolute top-2 left-2 origin-top-left bg-lab-blue px-2 py-[3px] font-mono text-[11px] font-semibold whitespace-nowrap text-white">
                          {c.barLabel} = {c.px} px
                        </span>
                      )}

                      <div data-keep-size className="absolute top-2 right-2 flex origin-top-right items-center gap-0.5">
                        {onMove && cards.length >= 2 && (
                          <>
                            <button
                              type="button"
                              disabled={c.n === 0}
                              onClick={() => onMove(c.n, -1)}
                              aria-label={`Сдвинуть кадр ${c.n + 1} левее`}
                              title="Сдвинуть левее (ближе к базовому кадру № 1)"
                              className="flex size-[22px] items-center justify-center border border-lab-sky/50 bg-lab-bg/85 text-lab-text transition-colors hover:border-lab-blue hover:bg-lab-blue hover:text-white disabled:opacity-30"
                            >
                              <ArrowLeft className="size-3" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={c.n === cards.length - 1}
                              onClick={() => onMove(c.n, 1)}
                              aria-label={`Сдвинуть кадр ${c.n + 1} правее`}
                              title="Сдвинуть правее"
                              className="flex size-[22px] items-center justify-center border border-lab-sky/50 bg-lab-bg/85 text-lab-text transition-colors hover:border-lab-blue hover:bg-lab-blue hover:text-white disabled:opacity-30"
                            >
                              <ArrowRight className="size-3" aria-hidden="true" />
                            </button>
                          </>
                        )}
                        <span className="flex h-[22px] min-w-[22px] items-center justify-center border border-lab-blue bg-lab-blue px-1 font-mono text-[11px] font-semibold text-white">
                          {c.n + 1}
                        </span>
                      </div>
                    </div>

                    <div
                      ref={track(`${c.p.id}:caption`)}
                      className="flex h-[64px] w-full origin-top-left flex-col items-center justify-center bg-lab-bg/88 px-2 font-mono whitespace-nowrap"
                    >
                      <span className="max-w-full truncate text-[11px] leading-4 text-lab-text/70" title={c.p.name}>
                        {c.p.name}
                      </span>
                      <span className="max-w-full truncate text-xs leading-4.5 font-medium text-white tabular-nums">{fmt(c.area)} мм²</span>
                      <span
                        className={c.change === null ? 'text-[11.5px] leading-5' : 'text-[20px] leading-5.5 font-semibold tabular-nums'}
                        style={{ color: c.deltaColor }}
                        title={c.change !== null ? 'Изменение площади относительно кадра № 1' : undefined}
                      >
                        {c.delta}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-center text-[15px] leading-normal text-lab-text/65">
                {canCompare
                  ? 'Отметьте два снимка или больше справа в порядке наблюдений.'
                  : 'Для сравнения нужны два снимка с эталоном и замкнутым контуром. Нажмите на неподходящий снимок справа, чтобы доразметить его.'}
              </div>
            )}
          </div>
        </div>
      </StageFrame>
    </Workspace>
  )
}

function DynamicsChart({ cards }: { cards: { p: Photo; area: number; delta: string; n: number }[] }) {
  const valid = cards.filter((c) => c.area > 0)
  if (valid.length < 2) return null
  const W = 720
  const H = 128
  const padL = 68
  const padR = 32
  const padT = 22
  const padB = 28
  const maxY = Math.max(...valid.map((c) => c.area)) * 1.15
  const minY = Math.max(0, Math.min(...valid.map((c) => c.area)) * 0.75)
  const spanY = Math.max(1e-3, maxY - minY)
  const xOf = (idx: number) => padL + (idx / Math.max(1, valid.length - 1)) * (W - padL - padR)
  const yOf = (val: number) => padT + (1 - (val - minY) / spanY) * (H - padT - padB)
  const baseArea = valid[0].area
  const baseY = yOf(baseArea)
  const poly = valid.map((c, i) => `${xOf(i).toFixed(1)},${yOf(c.area).toFixed(1)}`).join(' ')
  return (
    <div className="shrink-0 border border-lab-sky/25 bg-[#0A0D22]/85 px-3 py-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[116px] w-full overflow-visible font-mono">
        <line x1={padL} y1={baseY} x2={W - padR} y2={baseY} stroke="#6495ED" strokeOpacity={0.35} strokeDasharray="4 4" strokeWidth={1} />
        <text x={padL - 22} y={padT + 4} textAnchor="end" fill="rgba(232,236,250,.55)" fontSize={10}>
          {fmt(maxY, 0)}
        </text>
        <text x={padL - 22} y={H - padB} textAnchor="end" fill="rgba(232,236,250,.55)" fontSize={10}>
          {fmt(minY, 0)}
        </text>
        <text x={padL - 22} y={(padT + H - padB) / 2 + 3} textAnchor="end" fill="rgba(232,236,250,.45)" fontSize={9}>
          мм²
        </text>
        <polyline points={poly} fill="none" stroke="#E01E3C" strokeWidth={2.2} strokeLinejoin="round" />
        {valid.map((c, i) => {
          const x = xOf(i)
          const y = yOf(c.area)
          const lbl = c.p.day != null ? `Д${c.p.day}` : `#${c.n + 1}`
          return (
            <g key={c.p.id}>
              <circle cx={x} cy={y} r={4.5} fill="#070918" stroke="#E01E3C" strokeWidth={2} />
              <text x={x} y={y - 9} textAnchor="middle" fill="#FFFFFF" fontSize={10.5} fontWeight={600}>
                {fmt(c.area, 1)}
              </text>
              <text x={x} y={H - 8} textAnchor="middle" fill="rgba(232,236,250,.72)" fontSize={10}>
                {lbl} · {c.delta}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
