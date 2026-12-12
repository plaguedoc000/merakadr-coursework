import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Camera, Check, FolderPlus, LayoutGrid, LayoutList, Loader2, Plus, X } from 'lucide-react'
import FolderBrowser, { type FolderBrowserProps } from '@/components/FolderBrowser'
import { formatAreaMm2 } from '@/lib/format'
import { outline, scaleOf, totalsOf } from '@/lib/measure'
import type { Photo } from '@/lib/types'
import { cn } from '@/lib/utils'

type Props = FolderBrowserProps & {
  photos: Photo[]
  comparableIds: Set<string>
  activeId: string | null
  picking: boolean
  picked: string[]
  normIds: string[] | null
  onOpen: (id: string) => void
  onToggle: (photo: Photo) => void
  onEditFromPick: (id: string) => void
  onRemove: (id: string) => void
  onAdd: () => void
  onAddFolder: () => void
  onCapture?: () => void
  onSelectAll: () => void
  onApply: () => void
  onReset: () => void
  onCancel: () => void
  readingFolder: boolean
  importTotal: number
}

const BOX_W = 3
const BOX_H = 2
const COLS_KEY = 'merakadr.photoCols'

function readCols(): 1 | 2 {
  try {
    return localStorage.getItem(COLS_KEY) === '2' ? 2 : 1
  } catch {
    return 1
  }
}

// Правая панель: контекстный счётчик, переключение плотности (1/2 колонки), импорт и миниатюры со статусами.
// В режиме «Сравнение» показываются все фото папки: неподходящие приглушены с явной причиной и кликабельны для правки.
export default function PhotoList({
  photos,
  comparableIds,
  activeId,
  picking,
  picked,
  normIds,
  onOpen,
  onToggle,
  onEditFromPick,
  onRemove,
  onAdd,
  onAddFolder,
  onSelectAll,
  onApply,
  onReset,
  onCancel,
  readingFolder,
  importTotal,
  ...folderProps
}: Props) {
  const [cols, setCols] = useState<1 | 2>(readCols)

  function toggleCols() {
    setCols((prev) => {
      const next = prev === 1 ? 2 : 1
      try {
        localStorage.setItem(COLS_KEY, String(next))
      } catch {
        // игнорируем ошибки хранилища
      }
      return next
    })
  }

  const fit = (p: Photo) => Math.min(BOX_W / p.width, BOX_H / p.height)
  const normed = photos.filter((p) => normIds?.includes(p.id) && scaleOf(p) && p.width)
  // общий масштаб миниатюр в относительных единицах рамки 3:2
  const common = normed.length >= 2 ? Math.min(...normed.map((p) => fit(p) * scaleOf(p)!.ppm)) : null
  const comparableCount = photos.filter((p) => comparableIds.has(p.id)).length
  const allPicked = comparableCount > 0 && picked.length === comparableCount
  const compact = cols === 2

  return (
    <>
      <div className="sticky -top-4 z-10 -mx-5 -mt-4 flex shrink-0 items-center gap-1.5 border-b border-lab-sky/30 bg-lab-bg/92 px-5 pt-4 pb-3 backdrop-blur">
        <div className="mr-auto min-w-0 truncate pr-1 font-mono text-[13.5px] font-medium tracking-[.05em] text-lab-text/80">
          {picking ? (
            <>
              Готово <span className="font-semibold text-white">{comparableCount}</span>
              <span className="text-lab-text/50">/{photos.length}</span>
            </>
          ) : (
            <>
              Фото <span className="font-semibold text-white">{photos.length}</span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={toggleCols}
          aria-pressed={compact}
          title={compact ? 'Показать в 1 колонку' : 'Показать сеткой в 2 колонки'}
          aria-label={compact ? 'Переключить на 1 колонку' : 'Переключить на 2 колонки'}
          className="flex size-9 shrink-0 items-center justify-center border border-lab-sky/35 text-lab-text/75 transition-colors outline-none hover:border-lab-sky hover:bg-lab-blue/15 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue"
        >
          {compact ? <LayoutList className="size-4" aria-hidden="true" /> : <LayoutGrid className="size-4" aria-hidden="true" />}
        </button>
        <button
          type="button"
          onClick={onAdd}
          className="flex h-9 items-center justify-center border border-dashed border-lab-sky/45 px-2.5 font-mono text-[11px] font-medium tracking-[.07em] whitespace-nowrap text-lab-text/80 transition-colors outline-none hover:border-lab-sky hover:bg-lab-blue/12 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue"
        >
          + ФОТО
        </button>
        <button
          type="button"
          onClick={onAddFolder}
          title="Импортировать папку с подпапками"
          aria-label="Импортировать папку с фото"
          disabled={readingFolder}
          className="flex size-9 shrink-0 items-center justify-center border border-dashed border-lab-sky/45 text-lab-text/80 transition-colors outline-none hover:border-lab-sky hover:bg-lab-blue/12 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue disabled:opacity-50"
        >
          {readingFolder ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <FolderPlus className="size-4" aria-hidden="true" />}
        </button>
      </div>

      <FolderBrowser key={folderProps.currentFolder} {...folderProps} />
      <ImportStatus photos={folderProps.allPhotos} readingFolder={readingFolder} total={importTotal} />

      <div className={cn('grid gap-3', compact ? 'grid-cols-2 gap-2.5' : 'grid-cols-1')}>
        {photos.map((photo, index) => {
          const order = picked.indexOf(photo.id)
          const comparable = comparableIds.has(photo.id)
          const scaleInfo = scaleOf(photo)
          const hasMarker = !!scaleInfo
          const hasContour = photo.areas.some((a) => a.closed)
          const areaMm2 = hasMarker && hasContour ? totalsOf(photo).mm2 : 0
          const areaFormatted = areaMm2 > 0 ? formatAreaMm2(areaMm2) : null
          const warnings = (photo.server?.warnings ?? []).filter(
            (w) => !['HIGH_UNCERTAINTY', 'VERIFY_PITCH', 'VERIFY_SCALE', 'FIXED_SETUP'].includes(w.code),
          )
          const reviewStatus = photo.review?.status

          const s = photo.width && photo.height ? (common && normed.includes(photo) ? common / scaleInfo!.ppm : fit(photo)) : 0
          const wPct = s ? ((photo.width * s) / BOX_W) * 100 : 100
          const hPct = s ? ((photo.height * s) / BOX_H) * 100 : 100
          const leftPct = (100 - wPct) / 2
          const topPct = (100 - hPct) / 2

          const border = picking
            ? order >= 0
              ? { outline: '2px solid #5170FF', boxShadow: '0 0 18px rgba(81,112,255,.45)' }
              : { outline: '1px solid rgba(100,149,237,.24)', boxShadow: 'none' }
            : photo.id === activeId
              ? { outline: '2px solid #E01E3C', boxShadow: '0 0 18px rgba(224,30,60,.45)' }
              : { outline: '1px solid rgba(100,149,237,.25)', boxShadow: 'none' }

          const missingReason = !hasMarker ? 'Нет эталона' : !hasContour ? 'Нет контура' : null
          const handleClick = () => {
            if (!picking) onOpen(photo.id)
            else if (comparable) onToggle(photo)
            else onEditFromPick(photo.id)
          }

          return (
            <div key={photo.id} className={cn('group relative aspect-[3/2] w-full', picking && !comparable && 'opacity-60 transition-opacity hover:opacity-95')}>
              <button
                type="button"
                onClick={handleClick}
                aria-pressed={picking ? order >= 0 : photo.id === activeId}
                aria-label={
                  picking
                    ? comparable
                      ? `Отметить фото ${index + 1}: ${photo.name}`
                      : `Открыть фото ${index + 1} (${missingReason}) для правки`
                    : `Открыть фото ${index + 1}: ${photo.name}`
                }
                title={
                  picking && !comparable
                    ? `${photo.name} — ${missingReason}. Нажмите, чтобы открыть в редакторе`
                    : photo.name
                }
                className="relative block size-full overflow-hidden bg-[#070918] outline-offset-2 focus-visible:ring-2 focus-visible:ring-lab-blue"
                style={border}
              >
                {photo.width && photo.height ? (
                  <span
                    className="absolute transition-[left,top,width,height] duration-700 ease-[cubic-bezier(.6,0,.2,1)]"
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${wPct}%`,
                      height: `${hPct}%`,
                    }}
                  >
                    <img src={photo.url} alt="" draggable={false} className="absolute inset-0 size-full bg-lab-paper" />
                    <svg viewBox={`0 0 ${photo.width} ${photo.height}`} className="absolute inset-0 size-full">
                      {photo.areas
                        .filter((a) => a.closed)
                        .map((a) => (
                          <path
                            key={a.id}
                            fillRule="evenodd"
                            d={outline(a)}
                            fill="rgba(224,30,60,.16)"
                            stroke="#E01E3C"
                            strokeWidth={2}
                            strokeLinejoin="round"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                    </svg>
                  </span>
                ) : (
                  <img src={photo.url} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
                )}

                {photo.status === 'loading' && (
                  <span className="absolute inset-0 flex items-center justify-center bg-lab-bg/60">
                    <Loader2 className="size-5 animate-spin text-lab-text" />
                  </span>
                )}

                {/* Бейдж порядка или причины недоступности в режиме сравнения */}
                {picking && comparable && (
                  <span
                    className={cn(
                      'absolute top-2 right-2 flex items-center justify-center border-2 font-mono font-semibold text-white',
                      compact ? 'h-6 min-w-6 px-1 text-[11px]' : 'h-7 min-w-7 px-1.5 text-xs',
                    )}
                    style={{
                      borderColor: order >= 0 ? '#5170FF' : 'rgba(232,236,250,.7)',
                      background: order >= 0 ? '#5170FF' : 'rgba(4,5,15,.65)',
                      boxShadow: order >= 0 ? '0 0 14px rgba(81,112,255,.7)' : 'none',
                    }}
                  >
                    {order >= 0 ? order + 1 : ''}
                  </span>
                )}

                {picking && !comparable && missingReason && (
                  <span className="absolute top-1.5 right-1.5 flex items-center gap-1 border border-lab-warn/65 bg-lab-bg/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-lab-warn">
                    <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                    <span>{missingReason}</span>
                  </span>
                )}

                {/* Статус-индикаторы миниатюры: проверка, площадь, отсутствие эталона или замечание */}
                {!picking && photo.status === 'ready' && (!hasMarker || areaFormatted || warnings.length > 0 || reviewStatus === 'approved' || reviewStatus === 'rejected') && (
                  <span className="pointer-events-none absolute top-1.5 right-1.5 flex max-w-[calc(100%-36px)] items-center gap-1">
                    {reviewStatus === 'approved' && (
                      <span
                        title="Подтверждён при проверке"
                        className="flex size-5 shrink-0 items-center justify-center border border-emerald-400/70 bg-lab-bg/92 text-emerald-300"
                      >
                        <Check className="size-3" strokeWidth={2.5} aria-hidden="true" />
                      </span>
                    )}
                    {reviewStatus === 'rejected' && (
                      <span
                        title={photo.review?.reason ? `Отклонён: ${photo.review.reason}` : 'Отклонён при проверке'}
                        className="flex size-5 shrink-0 items-center justify-center border border-lab-red/80 bg-lab-bg/92 text-[#FF99A8]"
                      >
                        <X className="size-3" strokeWidth={2.5} aria-hidden="true" />
                      </span>
                    )}
                    {warnings.length > 0 && (
                      <span
                        title={warnings.map((w) => w.message).join(' · ')}
                        className="flex size-5 shrink-0 items-center justify-center border border-lab-warn/70 bg-lab-bg/90 text-lab-warn"
                      >
                        <AlertTriangle className="size-3" aria-hidden="true" />
                      </span>
                    )}
                    {!hasMarker ? (
                      <span className="flex items-center gap-1 border border-lab-warn/70 bg-lab-bg/90 px-1.5 py-0.5 font-mono text-[10px] font-medium text-lab-warn">
                        <AlertTriangle className="size-2.5 shrink-0" aria-hidden="true" />
                        {!compact && 'Нет эталона'}
                      </span>
                    ) : areaFormatted ? (
                      <span className="truncate border border-lab-red/70 bg-lab-bg/90 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-white tabular-nums">
                        {areaFormatted.value}
                        {!compact && ` ${areaFormatted.unit}`}
                      </span>
                    ) : null}
                  </span>
                )}

                <span
                  className={cn(
                    'absolute inset-x-0 bottom-0 truncate bg-lab-bg/85 text-left font-mono font-medium text-lab-text/88',
                    compact ? 'px-1.5 py-1 text-[10px]' : 'px-2 py-[5px] text-[11px]',
                  )}
                >
                  {photo.name}
                </span>
              </button>

              {!picking && photo.status === 'ready' && (
                <button
                  type="button"
                  onClick={() => onRemove(photo.id)}
                  aria-label={`Удалить фото ${index + 1}`}
                  title="Удалить фото"
                  className={cn(
                    'absolute top-1.5 left-1.5 flex size-6.5 items-center justify-center border border-lab-sky/40 bg-lab-bg/85 text-lab-text/80 opacity-0 transition-opacity outline-none group-hover:opacity-100 hover:border-lab-red hover:bg-lab-red/20 hover:text-white focus-visible:opacity-100',
                    photo.id === activeId && 'pointer-coarse:opacity-100',
                  )}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          )
        })}
      </div>

      {picking && (
        <div className="sticky bottom-0 mt-auto flex flex-col gap-2 border border-[#3549A6] bg-[#0A0D22] p-3.5 shadow-[0_-10px_30px_rgba(4,5,15,.92),0_0_20px_rgba(53,73,166,.25)]">
          <div className="flex items-center justify-between gap-2 font-mono text-xs font-medium">
            <button
              type="button"
              role="checkbox"
              aria-checked={allPicked}
              onClick={onSelectAll}
              disabled={!comparableCount}
              className="flex items-center gap-2 text-lab-text/85 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue disabled:opacity-40"
            >
              <span
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center border',
                  allPicked ? 'border-lab-blue bg-lab-blue text-white' : 'border-lab-sky/60',
                )}
              >
                {allPicked && <Check className="size-3" strokeWidth={3} />}
              </span>
              {allPicked ? 'СНЯТЬ ВСЕ' : 'ВЫБРАТЬ ВСЕ'}
            </button>
            <span className="shrink-0 font-semibold text-white">выбрано {picked.length}</span>
          </div>
          {comparableCount < photos.length && (
            <p className="text-[11px] leading-snug text-lab-text/70">
              Нажмите на кадр без эталона или контура, чтобы доразметить его.
            </p>
          )}
          <button
            type="button"
            onClick={onApply}
            disabled={picked.length < 2}
            className="flex h-[42px] items-center justify-center bg-lab-blue font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_20px_rgba(81,112,255,.45)] disabled:cursor-not-allowed disabled:opacity-35"
          >
            ПРИМЕНИТЬ В РЕДАКТОРЕ →
          </button>
          {normIds && (
            <button
              type="button"
              onClick={onReset}
              className="flex h-9 items-center justify-center border border-lab-red/60 font-mono text-[11px] font-semibold tracking-[.1em] text-[#FFB3BF] hover:bg-lab-red/15"
            >
              СБРОСИТЬ МАСШТАБ
            </button>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="pt-0.5 text-center font-mono text-[11px] font-medium tracking-[.1em] text-lab-text/65 hover:text-white"
          >
            ОТМЕНА
          </button>
        </div>
      )}
    </>
  )
}

// Телефон: лента миниатюр под фото, листается пальцем. Первая кнопка — камера для мгновенной съёмки.
export function PhotoStrip({
  photos,
  comparableIds,
  activeId,
  picking,
  picked,
  normIds,
  onOpen,
  onToggle,
  onEditFromPick,
  onRemove,
  onAdd,
  onAddFolder,
  onCapture,
  onSelectAll,
  onApply,
  onReset,
  onCancel,
  readingFolder,
  importTotal,
  ...folderProps
}: Props) {
  const row = useRef<HTMLDivElement>(null)
  const comparableCount = photos.filter((p) => comparableIds.has(p.id)).length
  const allPicked = comparableCount > 0 && picked.length === comparableCount

  useEffect(() => {
    row.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [activeId])

  return (
    <>
      <FolderBrowser key={folderProps.currentFolder} {...folderProps} compact />
      <ImportStatus photos={folderProps.allPhotos} readingFolder={readingFolder} total={importTotal} />
      <div className="flex items-center gap-1.5">
        {onCapture && (
          <button
            type="button"
            onClick={onCapture}
            title="Сделать фото на камеру"
            aria-label="Сделать фото на камеру"
            className="flex size-14 shrink-0 touch-manipulation items-center justify-center border border-lab-red/75 bg-lab-red/18 text-white shadow-[0_0_16px_rgba(224,30,60,.3)] outline-none hover:bg-lab-red/28 focus-visible:ring-2 focus-visible:ring-white [-webkit-tap-highlight-color:transparent]"
          >
            <Camera className="size-6" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={onAdd}
          title="Добавить фото из галереи"
          aria-label="Добавить фото из галереи"
          className={cn(
            'flex h-14 shrink-0 touch-manipulation items-center justify-center border border-dashed border-lab-sky/50 text-lab-text/80 outline-none hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue [-webkit-tap-highlight-color:transparent]',
            onCapture ? 'w-11' : 'size-14',
          )}
        >
          <Plus className="size-5.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onAddFolder}
          disabled={readingFolder}
          title="Импортировать папку с фото"
          aria-label="Импортировать папку с фото"
          className={cn(
            'flex h-14 shrink-0 touch-manipulation items-center justify-center border border-dashed border-lab-sky/50 text-lab-text/80 outline-none hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue disabled:opacity-50 [-webkit-tap-highlight-color:transparent]',
            onCapture ? 'w-11' : 'size-14',
          )}
        >
          {readingFolder ? <Loader2 className="size-5 animate-spin" aria-hidden="true" /> : <FolderPlus className="size-5" aria-hidden="true" />}
        </button>
        <div ref={row} className="flex min-w-0 flex-1 gap-2 overflow-x-auto overscroll-x-contain py-0.5 [scrollbar-width:none]">
          {photos.map((photo, index) => {
            const order = picked.indexOf(photo.id)
            const active = photo.id === activeId
            const comparable = comparableIds.has(photo.id)
            const hasMarker = !!scaleOf(photo)
            const hasContour = photo.areas.some((a) => a.closed)
            const outline = picking
              ? order >= 0
                ? '2px solid #5170FF'
                : '1px solid rgba(100,149,237,.3)'
              : active
                ? '2px solid #E01E3C'
                : '1px solid rgba(100,149,237,.3)'
            return (
              <div key={photo.id} data-active={active && !picking} className={cn('relative size-14 shrink-0', picking && !comparable && 'opacity-50')}>
                <button
                  type="button"
                  onClick={() => (!picking ? onOpen(photo.id) : comparable ? onToggle(photo) : onEditFromPick(photo.id))}
                  aria-pressed={picking ? order >= 0 : active}
                  aria-label={`${picking ? (comparable ? 'Отметить' : 'Доразметить') : 'Открыть'} фото ${index + 1}: ${photo.name}`}
                  className="relative block size-full touch-manipulation overflow-hidden [-webkit-tap-highlight-color:transparent]"
                  style={{ outline, outlineOffset: -1 }}
                >
                  <img src={photo.url} alt="" draggable={false} className="size-full bg-lab-paper object-cover select-none" />
                  {photo.status === 'loading' && (
                    <span className="absolute inset-0 flex items-center justify-center bg-lab-bg/55">
                      <Loader2 className="size-4 animate-spin text-lab-text" />
                    </span>
                  )}
                  {picking && comparable && order >= 0 && (
                    <span className="absolute top-1 right-1 flex h-5 min-w-5 items-center justify-center bg-lab-blue px-1 font-mono text-[11px] font-semibold text-white">
                      {order + 1}
                    </span>
                  )}
                  {photo.status === 'ready' && (
                    <span
                      className={cn(
                        'pointer-events-none absolute inset-x-0 bottom-0 h-[3px]',
                        !hasMarker ? 'bg-lab-warn' : hasContour ? 'bg-lab-red' : 'bg-lab-blue',
                      )}
                    />
                  )}
                </button>
                {active && !picking && photo.status === 'ready' && (
                  <button
                    type="button"
                    onClick={() => onRemove(photo.id)}
                    aria-label={`Удалить фото ${index + 1}`}
                    className="absolute top-0 right-0 flex size-7 touch-manipulation items-start justify-end p-0.5"
                  >
                    <span className="flex size-5 items-center justify-center border border-lab-sky/40 bg-lab-bg/85 text-lab-text">
                      <X className="size-3" />
                    </span>
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {picking && (
        <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold tracking-[.06em]">
          <button
            type="button"
            role="checkbox"
            aria-checked={allPicked}
            onClick={onSelectAll}
            disabled={!comparableCount}
            className="flex h-10 items-center gap-1.5 px-1 text-lab-text/85 disabled:opacity-40"
          >
            <span className={cn('flex size-4 shrink-0 items-center justify-center border', allPicked ? 'border-lab-blue bg-lab-blue text-white' : 'border-lab-sky/60')}>
              {allPicked && <Check className="size-3" strokeWidth={3} />}
            </span>
            ВСЕ
          </button>
          <span className="mr-auto text-lab-text/70">выбрано {picked.length}</span>
          {normIds && (
            <button type="button" onClick={onReset} className="flex h-10 items-center border border-lab-red/60 px-2.5 text-[#FFB3BF]">
              СБРОС
            </button>
          )}
          <button type="button" onClick={onCancel} className="flex h-10 items-center px-2 text-lab-text/60">
            ОТМЕНА
          </button>
          <button
            type="button"
            onClick={onApply}
            disabled={picked.length < 2}
            className="flex h-10 items-center bg-lab-blue px-3 text-white shadow-[0_0_16px_rgba(81,112,255,.45)] disabled:opacity-35"
          >
            ПРИМЕНИТЬ →
          </button>
        </div>
      )}
    </>
  )
}

function ImportStatus({ photos, readingFolder, total }: { photos: Photo[]; readingFolder: boolean; total: number }) {
  const loading = photos.filter((photo) => photo.status === 'loading').length
  if (!readingFolder && !loading) return null
  const count = Math.max(total, loading)
  const done = Math.max(0, count - loading)
  const pct = count > 0 ? Math.max(6, Math.round((done / count) * 100)) : 20

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-1.5 border border-lab-sky/35 bg-[#0A0D22] px-3 py-2 font-mono text-[11px] text-lab-text/85"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 truncate">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-lab-sky" aria-hidden="true" />
          {readingFolder ? 'Чтение структуры папки…' : `Загрузка и поиск эталона: ${done} / ${count}`}
        </span>
        {!readingFolder && <span className="shrink-0 font-semibold text-white tabular-nums">{pct}%</span>}
      </div>
      <div className="h-1 w-full overflow-hidden bg-lab-blue/20">
        <div
          className={cn('h-full bg-lab-blue transition-[width] duration-300', readingFolder && 'w-1/3 animate-pulse')}
          style={!readingFolder ? { width: `${pct}%` } : undefined}
        />
      </div>
    </div>
  )
}
