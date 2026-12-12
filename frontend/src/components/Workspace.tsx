import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { AlertTriangle, Check, ChevronDown, Redo2, Ruler, ScanLine, Shapes, Trash2, Undo2, Wand2, X } from 'lucide-react'
import type { Tool, Warning } from '@/lib/types'
import { useMobile } from '@/lib/useMobile'
import { cn } from '@/lib/utils'

// Каркас «Лаборатории»: слева инструменты, в центре фото, справа список фото.
// При hideRail (режим сравнения) левая колонка скрывается, отдавая ширину сравниваемым снимкам.
export function Shell({ panel, hideRail = false, children }: { panel: ReactNode; hideRail?: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col lg:grid lg:overflow-hidden',
        hideRail ? 'lg:grid-cols-[minmax(0,1fr)_380px]' : 'lg:grid-cols-[90px_minmax(0,1fr)_380px]',
      )}
    >
      {children}
      <aside className="order-2 flex max-h-[38dvh] shrink-0 flex-col gap-3.5 overflow-y-auto border-t border-lab-sky/20 bg-[rgb(4_5_15/.62)] px-3 py-2 lg:order-none lg:max-h-none lg:min-h-0 lg:border-t-0 lg:border-l lg:px-5 lg:py-4">
        {panel}
      </aside>
    </div>
  )
}

// Левая колонка с инструментами и середина с фото — внутри Shell
export default function Workspace({ rail, hideRail = false, children }: { rail?: ReactNode; hideRail?: boolean; children: ReactNode }) {
  return (
    <>
      {!hideRail && rail && (
        <nav
          aria-label="Инструменты"
          className="order-3 flex shrink-0 items-center gap-1 border-t border-lab-sky/20 px-2 pt-1.5 pb-[max(6px,env(safe-area-inset-bottom))] lg:order-none lg:flex-col lg:gap-1.5 lg:overflow-visible lg:border-t-0 lg:border-r lg:px-0 lg:py-[clamp(8px,calc(100dvh_-_680px),16px)] lg:[--rail-tool-height:clamp(40px,calc((100dvh_-_260px)/8),50px)]"
        >
          {rail}
        </nav>
      )}
      <section className="order-1 flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 px-2 pt-1.5 pb-1.5 lg:order-none lg:gap-2.5 lg:px-3.5 lg:pt-4 lg:pb-3.5">
        {children}
      </section>
    </>
  )
}

const TONES = {
  blue: { color: '#5170FF', bg: 'rgba(81,112,255,.18)', glow: '0 0 20px rgba(81,112,255,.5)' },
  red: { color: '#E01E3C', bg: 'rgba(224,30,60,.18)', glow: '0 0 20px rgba(224,30,60,.5)' },
  sky: { color: '#6495ED', bg: 'rgba(100,149,237,.18)', glow: '0 0 18px rgba(100,149,237,.45)' },
  neutral: { color: '#C7D2F8', bg: 'rgba(199,210,248,.14)', glow: '0 0 16px rgba(199,210,248,.3)' },
}

// Унифицированные векторные иконки (единая толщина штриха 1.85 px в гармонии с lucide-react)
const ICON_SQUARE = (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-full" aria-hidden="true">
    <rect x="4" y="4" width="12" height="12" strokeDasharray="3 2" />
    <circle cx="4" cy="4" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="16" cy="4" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="16" cy="16" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="4" cy="16" r="1.6" fill="currentColor" stroke="none" />
  </svg>
)

const ICON_SEGMENT = (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" className="size-full" aria-hidden="true">
    <path d="M3 5v10M17 5v10M3 10h14" />
    <circle cx="3" cy="10" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="17" cy="10" r="1.5" fill="currentColor" stroke="none" />
  </svg>
)

const ICON_POLYGON = (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" className="size-full" aria-hidden="true">
    <polygon points="5,4 15,3 17,12 11,17 3,13" strokeDasharray="3 1.8" />
    <circle cx="5" cy="4" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="15" cy="3" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="17" cy="12" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="11" cy="17" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="3" cy="13" r="1.7" fill="currentColor" stroke="none" />
  </svg>
)

export const UNDO_ARROW = <Undo2 className="size-full" strokeWidth={1.9} aria-hidden="true" />
export const REDO_ARROW = <Redo2 className="size-full" strokeWidth={1.9} aria-hidden="true" />

type RailButtonProps = {
  label: string
  hotkey?: string
  tone: keyof typeof TONES
  icon: ReactNode
  onClick?: () => void
  active?: boolean
  disabled?: boolean
  title?: string
}

// Тёмная подсказка справа от кнопки при наведении или фокусе
export function Tip({ id, head, hotkey, text, children }: { id?: string; head: string; hotkey?: string; text: string; children: ReactNode }) {
  return (
    <div className="group/tip relative flex shrink-0">
      {children}
      <div
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute top-1/2 left-full z-50 ml-3 w-max max-w-[270px] -translate-y-1/2 border border-[#3549A6] bg-[#0A0D22] px-3 py-2 opacity-0 shadow-[0_8px_30px_rgba(4,5,15,.92),0_0_20px_rgba(53,73,166,.3)] transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 group-hover/tip:delay-150 group-has-[:focus-visible]/tip:visible group-has-[:focus-visible]/tip:opacity-100"
      >
        <div className="mb-1 flex items-center gap-2 font-mono text-[11px] font-semibold tracking-[.08em] text-white">
          {head}
          {hotkey && <span className="border border-lab-sky/50 px-1 text-[10px] font-medium text-lab-text/80">{hotkey}</span>}
        </div>
        <div className="text-[12.5px] leading-[1.4] text-lab-text/85">{text}</div>
      </div>
    </div>
  )
}

export function RailButton({ label, hotkey, tone, icon, onClick, active, disabled, title }: RailButtonProps) {
  const t = TONES[tone]
  const tipId = useId()
  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      aria-describedby={title ? tipId : undefined}
      className="relative flex h-[var(--rail-tool-height,48px)] w-[62px] shrink-0 flex-col items-center justify-center gap-1 border pt-1 text-lab-text transition-colors outline-none hover:bg-white/[.04] focus-visible:ring-2 focus-visible:ring-lab-blue disabled:cursor-default disabled:opacity-45 [@media(max-height:740px)]:gap-0.5 [@media(max-height:740px)]:pt-0"
      style={{
        borderColor: active ? t.color : 'rgba(100,149,237,.26)',
        background: active ? t.bg : 'transparent',
        boxShadow: active ? t.glow : 'none',
      }}
    >
      <span className="flex size-[17px] shrink-0 items-center justify-center" style={{ color: t.color }}>
        {icon}
      </span>
      <span className="text-center font-mono text-[9.5px] leading-none font-medium tracking-[.01em] whitespace-pre-line uppercase">
        {label}
      </span>
      {hotkey && (
        <span className="absolute top-[2px] right-[3px] font-mono text-[8px] leading-none font-medium text-lab-text/55">
          {hotkey}
        </span>
      )}
    </button>
  )
  return title ? (
    <Tip id={tipId} head={label} hotkey={hotkey} text={title}>
      {button}
    </Tip>
  ) : (
    button
  )
}

type ToolRailProps = {
  tool?: Tool | null
  canUndo?: boolean
  canRedo?: boolean
  canDelete?: boolean
  zoom?: number
  disabled?: boolean
  onTool?: (tool: Tool) => void
  onUndo?: () => void
  onRedo?: () => void
  onDelete?: () => void
  onZoom?: (step: 1 | -1) => void
  onZoomReset?: () => void
  refTool?: 'marker' | 'segment'
}

export function ToolRail(props: ToolRailProps) {
  const mobile = useMobile()
  return mobile ? <MobileTools {...props} /> : <DesktopRail {...props} />
}

function RailDivider() {
  return <div className="my-0.5 h-px w-[46px] shrink-0 bg-lab-sky/20" aria-hidden="true" />
}

function DesktopRail({
  tool = null,
  canUndo,
  canRedo,
  canDelete,
  zoom = 1,
  disabled,
  onTool,
  onUndo,
  onRedo,
  onDelete,
  onZoom,
  onZoomReset,
}: ToolRailProps) {
  return (
    <>
      {/* Группа 1: Калибровка масштаба (эталон) — без двойного opacity на обёртке */}
      <div className="flex shrink-0 flex-col items-center">
        <span className={cn('pb-0.5 font-mono text-[8.5px] font-semibold tracking-[.12em] text-lab-sky/75', disabled && 'opacity-45')}>
          ЭТАЛОН
        </span>
        <div className="flex gap-1.5 lg:flex-col">
          <RailButton
            label="КВАДРАТ"
            hotkey="E"
            tone="blue"
            icon={ICON_SQUARE}
            active={tool === 'marker'}
            disabled={disabled}
            onClick={() => onTool?.('marker')}
            title="Квадратный эталон любого размера (по умолчанию 10 мм). Задайте сторону и поправьте 4 угла рамки"
          />
          <RailButton
            label="ОТРЕЗОК"
            hotkey="S"
            tone="blue"
            icon={ICON_SEGMENT}
            active={tool === 'segment'}
            disabled={disabled}
            onClick={() => onTool?.('segment')}
            title="Калибровка по линейке: протяните линию по предмету известной длины и введите её длину в мм"
          />
        </div>
      </div>

      <RailDivider />

      {/* Группа 2: Выделение области */}
      <div className="flex shrink-0 flex-col items-center">
        <span className={cn('pb-0.5 font-mono text-[8.5px] font-semibold tracking-[.12em] text-lab-red/80', disabled && 'opacity-45')}>
          КОНТУР
        </span>
        <div className="flex gap-1.5 lg:flex-col">
          <RailButton
            label="АВТО"
            hotkey="W"
            tone="red"
            icon={<Wand2 className="size-full" strokeWidth={1.85} aria-hidden="true" />}
            active={tool === 'auto'}
            disabled={disabled}
            onClick={() => onTool?.('auto')}
            title="Автообводка по клику внутри объекта"
          />
          <RailButton
            label="ОБЛАСТЬ"
            hotkey="A"
            tone="red"
            icon={ICON_POLYGON}
            active={tool === 'area'}
            disabled={disabled}
            onClick={() => onTool?.('area')}
            title="Ручной многоугольник по точкам. Замкнуть — щелчок по первой точке или Enter. Двойной клик по точке удаляет её"
          />
          <RailButton
            label="УДАЛИТЬ"
            hotkey="DEL"
            tone="red"
            icon={<Trash2 className="size-full" strokeWidth={1.85} aria-hidden="true" />}
            disabled={disabled || !canDelete}
            onClick={onDelete}
            title="Удалить выбранную область (Delete / Backspace)"
          />
        </div>
      </div>

      <RailDivider />

      {/* Группа 3: История, вид и измерение */}
      <div className="flex w-[62px] shrink-0 gap-1">
        <Tip head="ОТМЕНИТЬ" hotkey="Ctrl+Z" text="Отменить последнее изменение эталона или контура">
          <button
            type="button"
            onClick={onUndo}
            disabled={disabled || !canUndo}
            aria-label="Отменить последнее действие"
            className="flex h-8 w-[29px] items-center justify-center border border-lab-sky/26 text-lab-text/85 transition-colors outline-none hover:border-lab-sky/55 hover:bg-white/[.05] hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue disabled:cursor-default disabled:opacity-35"
          >
            <span className="flex size-3.5">{UNDO_ARROW}</span>
          </button>
        </Tip>
        <Tip head="ПОВТОРИТЬ" hotkey="Ctrl+Y" text="Вернуть отменённое действие (также Ctrl+Shift+Z)">
          <button
            type="button"
            onClick={onRedo}
            disabled={disabled || !canRedo}
            aria-label="Повторить отменённое действие"
            className="flex h-8 w-[29px] items-center justify-center border border-lab-sky/26 text-lab-text/85 transition-colors outline-none hover:border-lab-sky/55 hover:bg-white/[.05] hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue disabled:cursor-default disabled:opacity-35"
          >
            <span className="flex size-3.5">{REDO_ARROW}</span>
          </button>
        </Tip>
      </div>

      <RailButton
        label="ЛИНЕЙКА"
        hotkey="R"
        tone="sky"
        icon={<Ruler className="size-full" strokeWidth={1.85} aria-hidden="true" />}
        active={tool === 'ruler'}
        disabled={disabled}
        onClick={() => onTool?.('ruler')}
        title="Измерить линейное расстояние на фото в мм и см (Esc — убрать линию)"
      />

      <span className="lg:flex-1" />

      <Tip head="ПРИБЛИЖЕНИЕ" text="Ctrl (⌘) + колесо мыши. Двигать увеличенное фото — Пробел + ЛКМ или правой кнопкой. Нажмите на %, чтобы вернуть 100%">
        <div
          className={cn(
            'flex shrink-0 items-center border border-lab-sky/28 font-mono text-xs font-medium lg:w-[62px] lg:flex-col',
            disabled && 'pointer-events-none opacity-45',
          )}
        >
          <button
            type="button"
            onClick={() => onZoom?.(1)}
            aria-label="Крупнее"
            className="flex h-8 w-8 items-center justify-center text-base hover:bg-lab-blue/15 lg:w-full [@media(max-height:680px)]:h-7"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => onZoomReset?.()}
            disabled={zoom === 1}
            title="Сбросить приближение до 100%"
            aria-label={`Текущее приближение ${Math.round(zoom * 100)}%, нажмите для сброса до 100%`}
            className="flex h-7 w-full items-center justify-center border-y border-lab-sky/18 px-1 text-[11px] text-lab-text/80 transition-colors hover:bg-lab-blue/15 hover:text-white disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-lab-text/80 [@media(max-height:680px)]:h-6"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => onZoom?.(-1)}
            aria-label="Мельче"
            className="flex h-8 w-8 items-center justify-center text-base hover:bg-lab-blue/15 lg:w-full [@media(max-height:680px)]:h-7"
          >
            −
          </button>
        </div>
      </Tip>
    </>
  )
}

function ToolButton({ label, tone, icon, active, disabled, onClick }: Omit<RailButtonProps, 'hotkey' | 'title'>) {
  const t = TONES[tone]
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className="flex h-14 min-w-0 flex-1 touch-manipulation flex-col items-center justify-center gap-1.5 border text-lab-text outline-none [-webkit-tap-highlight-color:transparent] disabled:opacity-45"
      style={{
        borderColor: active ? t.color : 'rgba(100,149,237,.22)',
        background: active ? t.bg : 'transparent',
        boxShadow: active ? t.glow : 'none',
      }}
    >
      <span className="flex size-5 shrink-0 items-center justify-center" style={{ color: t.color }}>
        {icon}
      </span>
      <span className="font-mono text-[10px] font-medium tracking-[.04em]">{label}</span>
    </button>
  )
}

function MobileTools({ tool = null, disabled, onTool, refTool = 'marker' }: ToolRailProps) {
  const reference = tool === 'marker' || tool === 'segment'
  return (
    <>
      <ToolButton
        label="ЭТАЛОН"
        tone="blue"
        icon={refTool === 'segment' ? ICON_SEGMENT : ICON_SQUARE}
        active={reference}
        disabled={disabled}
        onClick={() => onTool?.(reference ? tool : refTool)}
      />
      <ToolButton
        label="АВТО"
        tone="red"
        icon={<Wand2 className="size-full" strokeWidth={1.9} aria-hidden="true" />}
        active={tool === 'auto'}
        disabled={disabled}
        onClick={() => onTool?.('auto')}
      />
      <ToolButton
        label="ОБЛАСТЬ"
        tone="red"
        icon={ICON_POLYGON}
        active={tool === 'area'}
        disabled={disabled}
        onClick={() => onTool?.('area')}
      />
      <ToolButton
        label="ЛИНЕЙКА"
        tone="sky"
        icon={<Ruler className="size-full" strokeWidth={1.9} aria-hidden="true" />}
        active={tool === 'ruler'}
        disabled={disabled}
        onClick={() => onTool?.('ruler')}
      />
    </>
  )
}

export function StageFrame({ children, className, style, ref }: { children?: ReactNode; className?: string; style?: CSSProperties; ref?: Ref<HTMLDivElement> }) {
  const corner = 'pointer-events-none absolute size-[26px]'
  return (
    <div
      ref={ref}
      className={cn(
        'lab-stage relative min-h-0 flex-1 overflow-hidden border border-lab-sky/18 lg:min-h-[260px]',
        className,
      )}
      style={style}
    >
      <span className={cn(corner, 'top-2 left-2 border-t-2 border-l-2 border-lab-blue')} />
      <span className={cn(corner, 'top-2 right-2 border-t-2 border-r-2 border-lab-red')} />
      <span className={cn(corner, 'bottom-2 left-2 border-b-2 border-l-2 border-lab-blue')} />
      <span className={cn(corner, 'right-2 bottom-2 border-r-2 border-b-2 border-lab-red')} />
      {children}
    </div>
  )
}

export function Scan() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute inset-x-0 h-[90px] border-b-2 border-lab-red bg-linear-to-b from-lab-red/0 to-lab-red/28 shadow-[0_8px_20px_rgba(224,30,60,.6)]"
        style={{ animation: 'om-scan 1.3s cubic-bezier(.5,0,.5,1) infinite' }}
      />
    </div>
  )
}

export type CalibrationPill = {
  label: string
  detail?: string
  warn?: boolean
  onClick: () => void
}

export function StageTitle({
  name,
  formatBadge,
  normed,
  reviewBadge,
  calibrationPill,
}: {
  name: string
  formatBadge?: string | null
  normed?: boolean
  reviewBadge?: { status: 'approved' | 'rejected' | 'pending'; reason?: string } | null
  calibrationPill?: CalibrationPill | null
}) {
  return (
    <div className="flex min-h-7 shrink-0 items-center justify-between gap-2 font-mono text-[11px] font-medium text-lab-text/75 lg:text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-lab-text" title={name}>
          {name}
        </span>
        {formatBadge && (
          <span className="hidden shrink-0 border border-lab-sky/35 bg-[#0A0D22] px-1.5 py-[2px] text-[10px] font-medium text-lab-sky sm:inline">
            {formatBadge}
          </span>
        )}
        {normed && <span className="shrink-0 bg-lab-blue px-2 py-[2px] text-[10.5px] font-semibold text-white">ОДИН МАСШТАБ</span>}
        {reviewBadge && reviewBadge.status !== 'pending' && (
          <span
            title={reviewBadge.reason || undefined}
            className={cn(
              'hidden shrink-0 items-center gap-1 border px-1.5 py-[2px] text-[10px] font-semibold sm:inline-flex',
              reviewBadge.status === 'approved'
                ? 'border-emerald-400/50 bg-emerald-500/12 text-emerald-300'
                : 'border-lab-red/60 bg-lab-red/15 text-[#FF99A8]',
            )}
          >
            {reviewBadge.status === 'approved' ? <Check className="size-3" aria-hidden="true" /> : <X className="size-3" aria-hidden="true" />}
            {reviewBadge.status === 'approved' ? 'Принят' : reviewBadge.reason ? `Отклонён: ${reviewBadge.reason}` : 'Отклонён'}
          </span>
        )}
      </div>

      {calibrationPill && (
        <button
          type="button"
          onClick={calibrationPill.onClick}
          title="Настроить эталон, шаг сетки, пресет оптики или скачать печатную рамку"
          className={cn(
            'flex h-7 shrink-0 items-center gap-1.5 border px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-lab-blue sm:px-2.5',
            calibrationPill.warn
              ? 'border-lab-warn/70 bg-lab-warn/14 text-lab-warn hover:bg-lab-warn/22'
              : 'border-lab-blue/55 bg-lab-blue/14 text-[#B8CCFF] hover:border-lab-blue hover:bg-lab-blue/26 hover:text-white',
          )}
        >
          {calibrationPill.warn ? (
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ScanLine className="size-3.5 shrink-0 text-lab-sky" aria-hidden="true" />
          )}
          <span className="font-semibold text-white">{calibrationPill.label}</span>
          {calibrationPill.detail && <span className="hidden text-[#9BB8FF] sm:inline">{calibrationPill.detail}</span>}
          <ChevronDown className="size-3 shrink-0 opacity-75" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export type AreaRowProps = {
  value: string
  unit?: string
  cm2?: string | null
  missingMarker?: boolean
  hasMetrics?: boolean
  onOpenMetrics?: () => void
  onOpenCalibration?: () => void
  warnings?: Warning[]
}

// Строка результата под фото: площадь, кнопка «Метрики» и замечания при наличии проблем
export function AreaRow({
  value,
  unit = 'мм²',
  cm2,
  missingMarker,
  hasMetrics = false,
  onOpenMetrics,
  onOpenCalibration,
  warnings = [],
}: AreaRowProps) {
  const [warnOpen, setWarnOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!warnOpen) return
    const onDown = (e: PointerEvent) => !boxRef.current?.contains(e.target as Node) && setWarnOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setWarnOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [warnOpen])

  return (
    <div className="hidden min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 font-mono lg:flex">
      <span className="text-xs font-semibold tracking-[.16em] text-lab-text/80">ПЛОЩАДЬ</span>
      <div
        className="flex items-baseline gap-2.5 border border-lab-red bg-[#070918] px-3.5 py-1.5 whitespace-nowrap shadow-[0_0_20px_rgba(224,30,60,.4)]"
        aria-live="polite"
      >
        <span className="text-[17px] leading-tight font-semibold text-white tabular-nums">
          S = {value} {unit}
        </span>
        {cm2 && <span className="text-[13.5px] font-medium text-lab-text/85 tabular-nums">{cm2}</span>}
      </div>

      {onOpenMetrics && (
        <button
          type="button"
          onClick={onOpenMetrics}
          title="Полная морфометрия: Ферет, эллипс, форма, отверстия и интенсивность TIFF"
          className={cn(
            'flex h-[38px] items-center gap-1.5 border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-lab-blue',
            hasMetrics
              ? 'border-lab-sky/50 bg-[#0A0D22] text-white hover:border-lab-blue hover:bg-lab-blue/18'
              : 'border-lab-sky/28 bg-[#070918]/70 text-lab-text/75 hover:border-lab-sky/55 hover:text-white',
          )}
        >
          <Shapes className="size-3.5 shrink-0 text-lab-sky" aria-hidden="true" />
          <span>Метрики</span>
        </button>
      )}

      {(missingMarker || warnings.length > 0) && (
        <div className="ml-auto flex items-center gap-2">
          {missingMarker && (
            <button
              type="button"
              onClick={onOpenCalibration}
              className="flex items-center gap-1.5 border border-lab-warn/70 bg-lab-warn/15 px-3 py-1.5 text-xs font-medium text-lab-warn transition-colors hover:bg-lab-warn/25"
            >
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              Эталон не найден
            </button>
          )}

          {warnings.length > 0 && (
            <div ref={boxRef} className="relative">
              <button
                type="button"
                onClick={() => setWarnOpen((v) => !v)}
                aria-expanded={warnOpen}
                className="flex items-center gap-1.5 border border-lab-warn/75 bg-lab-warn/16 px-3 py-1.5 text-xs font-semibold text-lab-warn transition-colors outline-none hover:bg-lab-warn/25 focus-visible:ring-2 focus-visible:ring-lab-warn"
              >
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{warnings.length === 1 ? 'Замечание' : `Замечания (${warnings.length})`}</span>
              </button>
              {warnOpen && (
                <div className="absolute right-0 bottom-full z-50 mb-2 w-80 border border-lab-warn/65 bg-[#0A0D22] p-3.5 shadow-[0_12px_36px_rgba(4,5,15,.95),0_0_24px_rgba(245,165,36,.22)]">
                  <div className="mb-2 flex items-center justify-between border-b border-lab-warn/25 pb-1.5">
                    <span className="flex items-center gap-1.5 text-xs font-semibold tracking-[.06em] text-lab-warn uppercase">
                      <AlertTriangle className="size-3.5" aria-hidden="true" />
                      Контроль точности
                    </span>
                    <button
                      type="button"
                      onClick={() => setWarnOpen(false)}
                      aria-label="Закрыть предупреждения"
                      className="text-lab-text/70 hover:text-white"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <ul className="flex flex-col gap-2 text-[12.5px] leading-relaxed text-lab-text/90">
                    {warnings.map((w) => (
                      <li key={w.code} className="border-l-2 border-lab-warn/75 pl-2.5">
                        {w.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
