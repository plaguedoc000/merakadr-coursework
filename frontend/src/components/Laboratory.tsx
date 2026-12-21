import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileDown,
  Frame,
  Grid3X3,
  Layers,
  ListChecks,
  Loader2,
  Microscope,
  Printer,
  RotateCcw,
  Ruler,
  ScanLine,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, type ApiImage, type Batch, type OperatorComparison, type Optics, type Reference, type Review, type SeriesReport } from '@/lib/api'
import { fmt, formatAreaMm2, formatLengthMm } from '@/lib/format'
import { scaleOf, totalsOf } from '@/lib/measure'
import type { Photo, Tool } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Morphometry } from './Morphometry'

const REFERENCE_TITLES: Record<string, string> = {
  grid: 'Миллиметровая сетка',
  ruler: 'Метрическая линейка',
  scale_bar: 'Масштабная плашка',
  frame: 'Печатная рамка',
  preset: 'Пресет оптики',
  square: 'Квадратный эталон',
  segment: 'Отрезок вручную',
}

const DECISIONS = { approved: 'Принят', rejected: 'Отклонён', pending: 'На проверке' } as const

const PAPER_SIZES = [
  { id: 'A6', dims: '105 × 148 мм · коврик для мыши' },
  { id: 'A5', dims: '148 × 210 мм' },
  { id: 'A4', dims: '210 × 297 мм' },
  { id: 'A3', dims: '297 × 420 мм' },
  { id: 'Letter', dims: '215,9 × 279,4 мм' },
] as const

const REJECT_REASONS = ['Неточный контур', 'Размытый кадр', 'Нет эталона', 'Блик или тень'] as const

const PITCH_PRESETS = [
  { value: '', label: 'Авто' },
  { value: '1', label: '1 мм' },
  { value: '5', label: '5 мм' },
  { value: '10', label: '10 мм' },
] as const

const isBatchPending = (job: Batch) => ['queued', 'running', 'stopping'].includes(job.state)

type Protocol = { name: string; examples: string[]; preset?: Optics }
export type LabPage = 'scale' | 'metrics' | 'batch' | 'validation' | 'reject' | 'print'

type UseLabArgs = {
  group: string
  folder: string
  photos: Photo[]
  active: Photo | null
  flush: () => Promise<void>
  replace: (image: ApiImage) => void
  onPatchMeta?: (id: string, patch: { subject?: string | null; day?: number | null }) => void
  onReview: (id: string, review: Review) => void
  open: (photo: Photo) => void
  onSelectTool: (tool: Tool) => void
}

function loadSaved<T>(key: string): T[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export function useLaboratory({
  group,
  folder,
  photos,
  active,
  replace,
  onPatchMeta,
  onReview,
  flush,
  open,
  onSelectTool,
}: UseLabArgs) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [page, setPage] = useState<LabPage>('scale')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pitch, setPitch] = useState('')
  const [paper, setPaper] = useState('A4')
  const [grid, setGrid] = useState(true)
  const [seriesReport, setSeriesReport] = useState<SeriesReport | null>(null)
  const [operatorCmp, setOperatorCmp] = useState<OperatorComparison | null>(null)

  const presetKey = 'merakadr-optics-' + group
  const jobKey = 'merakadr-batch-' + group
  const protocolKey = 'merakadr-protocols-' + group

  const [activeGroup, setActiveGroup] = useState(group)
  const [protocols, setProtocols] = useState<Protocol[]>(() => loadSaved<Protocol>(protocolKey))
  const [protocolName, setProtocolName] = useState('')
  const [presets, setPresets] = useState<Optics[]>(() => loadSaved<Optics>(presetKey))
  const [presetInputName, setPresetInputName] = useState('')
  const [presetName, setPresetName] = useState('')
  const [examples, setExamples] = useState<string[]>([])
  const [recursive, setRecursive] = useState(false)
  const [queue, setQueue] = useState<string[] | null>(null)
  const [reason, setReason] = useState('')
  const [jobId, setJobId] = useState<string | null>(() => sessionStorage.getItem(jobKey))
  const [job, setJob] = useState<Batch | null>(null)

  if (activeGroup !== group) {
    setActiveGroup(group)
    setProtocols(loadSaved<Protocol>(protocolKey))
    setPresets(loadSaved<Optics>(presetKey))
    setJobId(sessionStorage.getItem(jobKey))
    setJob(null)
    setQueue(null)
    setPresetName('')
    setExamples([])
  }

  const latestReplace = useRef(replace)
  useEffect(() => {
    latestReplace.current = replace
  }, [replace])

  const current = active?.serverId ? active : null
  const scale = current ? scaleOf(current) : null
  const cal = current?.server?.calibration
  const reference = cal?.reference ?? cal?.kind ?? 'square'
  const selectedPreset = presets.find((p) => p.name === presetName)

  const folderItems = useMemo(
    () =>
      photos
        .filter((p) => p.serverId && p.folderPath === folder)
        .sort((a, b) => (a.folderPath + '/' + a.name).localeCompare(b.folderPath + '/' + b.name, 'ru', { numeric: true })),
    [photos, folder],
  )

  const recursiveItems = useMemo(
    () =>
      photos
        .filter((p) => p.serverId && (p.folderPath === folder || !folder || p.folderPath.startsWith(folder + '/')))
        .sort((a, b) => (a.folderPath + '/' + a.name).localeCompare(b.folderPath + '/' + b.name, 'ru', { numeric: true })),
    [photos, folder],
  )

  const items = recursive ? recursiveItems : folderItems
  const training = photos.filter((p) => p.areas.some((a) => a.closed) && examples.includes(p.serverId!))
  const choices = [
    ...training.filter((p) => !items.includes(p)),
    ...items.filter((p) => p.areas.some((a) => a.closed)),
  ]
  const targets = items.filter((p) => !training.length || !p.areas.some((a) => a.closed))
  const skippedMeasured = training.length ? items.filter((p) => p.areas.some((a) => a.closed) && !examples.includes(p.serverId!)).length : 0

  const byId = new Map(photos.map((p) => [p.serverId, p]))
  const frames = queue ? queue.map((id) => byId.get(id)).filter((p): p is Photo => !!p) : []
  const index = frames.findIndex((p) => p.id === current?.id)
  const isReviewing = index >= 0
  const running = !!jobId
  const status = current?.review
  const area = current ? totalsOf(current).mm2 : 0
  const previous = index > 0 ? totalsOf(frames[index - 1]).mm2 : 0
  const jump = previous > 0 && area > 0 && (area / previous > 1.5 || area / previous < 0.5)

  function openPage(next: LabPage) {
    setError('')
    if (next === 'scale') {
      setPitch(cal?.pitch_mm ? String(cal.pitch_mm).replace('.', ',') : '')
    }
    if (next === 'batch') {
      setRecursive(false)
      // Умный выбор примеров: если активный кадр размечен — берём его; иначе до 3 размеченных в папке
      const measuredInFolder = folderItems.filter((p) => p.areas.some((a) => a.closed))
      if (current && current.areas.some((a) => a.closed)) {
        setExamples([current.serverId!])
      } else if (measuredInFolder.length > 0) {
        setExamples(measuredInFolder.slice(0, 3).map((p) => p.serverId!))
      } else {
        setExamples([])
      }
    }
    if (next === 'reject') {
      setReason(status?.reason ?? '')
    }
    if (next === 'validation') {
      const targetIds = recursiveItems.map((p) => p.serverId!).filter(Boolean)
      if (targetIds.length) {
        setSeriesReport(null)
        void api.series(targetIds).then(setSeriesReport).catch((e) => setError(e instanceof Error ? e.message : 'Не удалось загрузить протокол валидации'))
      }
    }
    setPage(next)
    dialogRef.current?.showModal()
  }

  function close() {
    dialogRef.current?.close()
    setError('')
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await flush()
      await action()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Не удалось выполнить операцию'
      if (dialogRef.current?.open) setError(message)
      else toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  function detect(kind: Reference, explicitPitch?: string) {
    if (!current) return
    void run(async () => {
      const rawPitch = explicitPitch !== undefined ? explicitPitch : pitch
      const step = Number(rawPitch.replace(',', '.'))
      const usePitch = rawPitch.trim() !== '' && (kind === 'grid' || kind === 'ruler')
      if (usePitch && !(step >= 0.5 && step <= 100)) throw new Error('Шаг деления должен быть от 0,5 до 100 мм')
      const img = await api.reference(current.serverId!, kind, usePitch ? step : undefined)
      replace(img)
      toast.success(`${REFERENCE_TITLES[kind]} · ${fmt(img.calibration!.px_per_mm, 2)} пикс/мм`)
      close()
    })
  }

  function savePresets(next: Optics[]) {
    try {
      localStorage.setItem(presetKey, JSON.stringify(next))
      setPresets(next)
    } catch {
      setError('Браузер запретил запись. Проверьте настройки хранилища.')
    }
  }

  function saveProtocols(next: Protocol[]) {
    try {
      localStorage.setItem(protocolKey, JSON.stringify(next))
      setProtocols(next)
      setProtocolName('')
      setError('')
    } catch {
      setError('Не удалось сохранить протокол в этом браузере')
    }
  }

  function applyProtocol(protocol: Protocol) {
    const ids = protocol.examples
    if (ids.some((id) => !photos.some((p) => p.serverId === id && p.areas.some((a) => a.closed)))) {
      setError('Учебный кадр или его контур удалён. Сохраните новый протокол.')
      return
    }
    if (
      protocol.preset &&
      !presets.some(
        (p) =>
          p.name === protocol.preset!.name &&
          p.width === protocol.preset!.width &&
          p.height === protocol.preset!.height &&
          p.px_per_mm === protocol.preset!.px_per_mm,
      )
    ) {
      setError('Пресет оптики изменён или удалён. Выберите актуальный пресет.')
      return
    }
    setExamples(ids)
    setPresetName(protocol.preset?.name ?? '')
    setError('')
  }

  function beginReview(ids: string[]) {
    const first = photos.find((p) => p.serverId === ids[0])
    if (!first) return
    setQueue(ids)
    open(first)
    close()
  }
  const latestBeginReview = useRef(beginReview)
  useEffect(() => {
    latestBeginReview.current = beginReview
  })

  function move(delta: number) {
    if (frames.length) open(frames[(index + delta + frames.length) % frames.length])
  }

  function decide(decision: Review['status'], customReason?: string) {
    if (!current) return
    const text = customReason !== undefined ? customReason : reason
    void run(async () => {
      const review = await api.review(current.serverId!, decision, text)
      onReview(current.id, review)
      close()
      const next = [...frames.slice(index + 1), ...frames.slice(0, index)].find(
        (p) => !p.review || p.review.status === 'pending',
      )
      if (next && decision !== 'pending') open(next)
      else if (!next && decision !== 'pending') toast.success('Проверка серии завершена')
    })
  }

  useEffect(() => {
    if (!isReviewing) return
    function key(e: KeyboardEvent) {
      if (
        document.querySelector('dialog[open]') ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable=true]')
      )
        return
      if (e.key === 'ArrowLeft') move(-1)
      else if (e.key === 'ArrowRight') move(1)
      else if (e.code === 'KeyY') decide('approved')
      else if (e.code === 'KeyN') openPage('reject')
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  useEffect(() => {
    if (!jobId) return
    let cancelled = false
    let timer = 0
    const refresh = async () => {
      try {
        const update = await api.batch(jobId)
        if (cancelled) return
        setJob(update)
        if (isBatchPending(update)) {
          timer = window.setTimeout(refresh, 850)
          return
        }
        for (let i = 0; i < update.updated.length; i += 6) {
          const images = await Promise.allSettled(update.updated.slice(i, i + 6).map((id) => api.getImage(id)))
          if (cancelled) return
          for (const result of images) if (result.status === 'fulfilled') latestReplace.current(result.value)
        }
        const errCount = Object.keys(update.errors).length
        if (errCount > 0) {
          toast.warning(`Обработано ${update.updated.length}, пропущено ${errCount}. Откройте «Серия» для проверки.`)
        } else {
          toast.success(`Серия обработана: ${update.updated.length} кадров`, {
            action: update.updated.length
              ? {
                  label: 'Проверить',
                  onClick: () => latestBeginReview.current(update.updated),
                }
              : undefined,
          })
        }
      } catch (e) {
        if (!cancelled) toast.error(e instanceof Error ? e.message : 'Ошибка пакетной обработки')
      }
      if (!cancelled) {
        setJobId(null)
        sessionStorage.removeItem(jobKey)
      }
    }
    void refresh()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [jobId, jobKey])

  function startBatch() {
    void run(async () => {
      const { id } = await api.startBatch(
        targets.map((p) => p.serverId!),
        training.map((p) => p.serverId!),
        selectedPreset,
      )
      setJob(null)
      setJobId(id)
      sessionStorage.setItem(jobKey, id)
    })
  }

  const batchProgress = running ? (job ? `${job.done}/${job.total}` : '…') : null

  const reviewBanner: ReactNode =
    isReviewing && current ? (
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border border-lab-blue/55 bg-lab-blue/14 px-2.5 py-1.5 font-mono text-xs lg:px-3">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => move(-1)}
            aria-label="Предыдущий кадр"
            className="flex size-7 items-center justify-center border border-lab-sky/40 bg-[#0A0D22] text-lab-text hover:border-lab-blue hover:text-white"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </button>
          <span className="min-w-[46px] text-center font-semibold text-white tabular-nums">
            {index + 1} / {frames.length}
          </span>
          <button
            type="button"
            onClick={() => move(1)}
            aria-label="Следующий кадр"
            className="flex size-7 items-center justify-center border border-lab-sky/40 bg-[#0A0D22] text-lab-text hover:border-lab-blue hover:text-white"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          disabled={busy || !scale || !area}
          onClick={() => decide('approved')}
          className="flex h-7 items-center gap-1 border border-emerald-400/60 bg-emerald-500/18 px-2.5 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Check className="size-3.5" aria-hidden="true" />
          <span>Принять</span>
          <span className="hidden text-emerald-300/75 sm:inline">Y</span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => openPage('reject')}
          className="flex h-7 items-center gap-1 border border-lab-red/65 bg-lab-red/18 px-2.5 text-[11px] font-semibold text-[#FFB3BF] transition-colors hover:bg-lab-red/30 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <X className="size-3.5" aria-hidden="true" />
          <span>Отклонить</span>
          <span className="hidden text-[#FFB3BF]/75 sm:inline">N</span>
        </button>

        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px]">
          <span
            className={cn(
              'font-medium',
              status?.status === 'approved'
                ? 'text-emerald-300'
                : status?.status === 'rejected'
                  ? 'text-[#FF99A8]'
                  : 'text-lab-text/75',
            )}
          >
            {DECISIONS[status?.status ?? 'pending']}
            {status?.reason ? `: ${status.reason}` : ''}
          </span>
          {status?.score != null && (
            <span className={cn('tabular-nums', status.score < 0.55 ? 'text-lab-warn' : 'text-lab-text/70')}>
              Сходство {fmt(status.score * 100, 0)}%
            </span>
          )}
          {(!scale || jump || job?.errors[current.serverId!]) && (
            <span className="flex items-center gap-1 text-lab-warn">
              <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
              {!scale ? 'Нет эталона' : jump ? 'Резкий скачок площади' : job?.errors[current.serverId!]}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setQueue(null)}
          aria-label="Завершить проверку"
          title="Закрыть панель проверки"
          className="ml-auto flex h-7 items-center gap-1 border border-lab-sky/35 px-2 text-[11px] text-lab-text/75 hover:border-lab-sky hover:text-white"
        >
          <X className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Готово</span>
        </button>
      </div>
    ) : null

  const dialogTitle: Record<LabPage, string> = {
    scale: 'Эталон и калибровка',
    metrics: 'Морфометрия области',
    batch: 'Пакетная обработка серии',
    validation: 'Протокол валидации',
    reject: 'Отклонить кадр',
    print: 'Печатная рамка PDF',
  }

  const dialog = (
    <dialog
      ref={dialogRef}
      aria-labelledby="lab-dialog-heading"
      onCancel={() => setError('')}
      onClick={(e) => {
        if (e.target === dialogRef.current) close()
      }}
      className={cn(
        'm-auto max-h-[90dvh] w-[min(42rem,94vw)] overflow-y-auto border border-[#3549A6] bg-[#0A0D22] p-0 text-lab-text shadow-[0_24px_70px_rgba(0,0,0,.88),0_0_32px_rgba(53,73,166,.3)] backdrop:bg-[#04050f]/82',
        (page === 'metrics' || page === 'validation') && 'w-[min(50rem,94vw)]',
        page === 'reject' && 'w-[min(28rem,94vw)]',
      )}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-lab-sky/25 bg-[#0A0D22]/96 px-5 py-3.5 backdrop-blur">
        <div className="flex items-center gap-2.5">
          {page === 'scale' && <ScanLine className="size-4 text-lab-sky" aria-hidden="true" />}
          {page === 'metrics' && <SlidersHorizontal className="size-4 text-lab-sky" aria-hidden="true" />}
          {page === 'batch' && <Layers className="size-4 text-lab-sky" aria-hidden="true" />}
          {page === 'validation' && <ListChecks className="size-4 text-lab-sky" aria-hidden="true" />}
          {page === 'print' && <Printer className="size-4 text-lab-sky" aria-hidden="true" />}
          <h2 id="lab-dialog-heading" className="text-base font-semibold text-white">
            {dialogTitle[page]}
          </h2>
        </div>
        <button
          type="button"
          aria-label="Закрыть"
          onClick={close}
          className="flex size-8 items-center justify-center border border-lab-sky/30 text-lab-text/75 transition-colors hover:border-lab-sky hover:text-white"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex flex-col gap-5 p-5 text-[13px] leading-relaxed">
        {/* 1. МОРФОМЕТРИЯ */}
        {current && page === 'metrics' && (
          <Morphometry
            key={current.id}
            photo={current}
            onMetaSaved={(patch) => onPatchMeta?.(current.id, patch)}
          />
        )}

        {/* 1b. ПРОТОКОЛ ВАЛИДАЦИИ И СРАВНЕНИЕ ОПЕРАТОРОВ */}
        {page === 'validation' && (
          <div className="flex flex-col gap-4">
            {seriesReport ? (
              <>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {renderStatTile('Всего кадров', String(seriesReport.validation.total_images))}
                  {renderStatTile(
                    'Покадровая калибровка',
                    `${fmt(seriesReport.validation.per_frame_pct, 0)}%`,
                    `${seriesReport.validation.per_frame_calibrated} из ${seriesReport.validation.calibrated_images}`,
                  )}
                  {renderStatTile(
                    'Без правок (<0,5%)',
                    seriesReport.validation.accepted_unchanged_pct != null
                      ? `${fmt(seriesReport.validation.accepted_unchanged_pct, 0)}%`
                      : '—',
                    seriesReport.validation.auto_measured_images ? `авто-кадров: ${seriesReport.validation.auto_measured_images}` : 'нет авто-записей',
                  )}
                  {renderStatTile(
                    'Медианный Dice',
                    seriesReport.validation.median_operator_dice != null
                      ? fmt(seriesReport.validation.median_operator_dice, 3)
                      : '—',
                    seriesReport.validation.median_operator_delta_pct != null
                      ? `правка мед. ${fmt(seriesReport.validation.median_operator_delta_pct, 1)}%`
                      : 'авто vs оператор',
                  )}
                </div>

                {seriesReport.calibration_alerts.map((a, idx) => (
                  <div key={idx} className="flex items-start gap-2 border border-lab-warn/60 bg-lab-warn/10 px-3 py-2 text-xs text-lab-warn">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{a.message}</span>
                  </div>
                ))}
              </>
            ) : (
              <p className="text-xs text-lab-text/70">Загрузка сводки валидации…</p>
            )}

            <div className="flex flex-wrap items-center gap-2 border-t border-lab-sky/20 pt-3.5">
              <button
                type="button"
                disabled={busy || !recursiveItems.length}
                onClick={() =>
                  void run(async () => {
                    const data = await api.validationReportJson(recursiveItems.map((p) => p.serverId!))
                    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    a.download = 'merakadr_validation_report.json'
                    document.body.appendChild(a)
                    a.click()
                    a.remove()
                    URL.revokeObjectURL(url)
                  })
                }
                className="flex h-8 items-center gap-1.5 border border-lab-sky/45 bg-[#070918] px-3 text-xs font-medium text-white hover:border-lab-blue hover:bg-lab-blue/15 disabled:opacity-40"
              >
                <Download className="size-3.5 text-lab-sky" aria-hidden="true" />
                <span>Скачать JSON этой разметки</span>
              </button>

              <label className="flex h-8 cursor-pointer items-center gap-1.5 border border-lab-blue bg-lab-blue/22 px-3 text-xs font-semibold text-white hover:bg-lab-blue/35">
                <ListChecks className="size-3.5 text-lab-sky" aria-hidden="true" />
                <span>Сравнить с JSON 2-го оператора</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (!file || !recursiveItems.length) return
                    void run(async () => {
                      const parsed = JSON.parse(await file.text())
                      const res = await api.compareOperators(
                        recursiveItems.map((p) => p.serverId!),
                        parsed,
                      )
                      setOperatorCmp(res)
                    })
                  }}
                />
              </label>

              <button
                type="button"
                disabled={busy || !recursiveItems.length}
                onClick={() =>
                  void run(async () => {
                    const blob = await api.exportXlsx(recursiveItems.map((p) => p.serverId!))
                    const url = URL.createObjectURL(blob)
                    const a = document.createElement('a')
                    a.href = url
                    a.download = 'merakadr_report.xlsx'
                    document.body.appendChild(a)
                    a.click()
                    a.remove()
                    URL.revokeObjectURL(url)
                  })
                }
                className="ml-auto flex h-8 items-center gap-1.5 bg-lab-blue px-3 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-40"
              >
                <FileDown className="size-3.5" aria-hidden="true" />
                <span>Excel (.xlsx)</span>
              </button>
            </div>

            {operatorCmp && (
              <div className="flex flex-col gap-3 border border-lab-sky/25 bg-[#070918]/80 p-3.5">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {renderStatTile('Совпало кадров', String(operatorCmp.n_matched))}
                  {renderStatTile(
                    'ICC(2,1)',
                    operatorCmp.icc_2_1 != null ? fmt(operatorCmp.icc_2_1, 3) : '—',
                    'согласие операторов',
                  )}
                  {renderStatTile(
                    'Мед. |расхождение|',
                    `${fmt(operatorCmp.median_abs_diff_pct, 2)}%`,
                    `P90: ${fmt(operatorCmp.p90_abs_diff_pct, 2)}%`,
                  )}
                  {renderStatTile(
                    'Блэнд–Альтман',
                    `${operatorCmp.mean_bias_mm2 > 0 ? '+' : ''}${fmt(operatorCmp.mean_bias_mm2, 1)} мм²`,
                    `LoA: ${fmt(operatorCmp.loa_low_mm2, 1)}..${fmt(operatorCmp.loa_high_mm2, 1)}`,
                  )}
                </div>
                <div className="max-h-56 overflow-auto border border-lab-sky/20">
                  <table className="w-full text-left text-[11.5px] tabular-nums">
                    <thead className="border-b border-lab-sky/20 bg-[#0A0D22] text-[10.5px] text-lab-text/70">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Файл</th>
                        <th className="px-2.5 py-1.5 font-medium">Оп. A, мм²</th>
                        <th className="px-2.5 py-1.5 font-medium">Оп. B, мм²</th>
                        <th className="px-2.5 py-1.5 font-medium">Δ, %</th>
                        <th className="px-2.5 py-1.5 font-medium">Dice</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-lab-sky/12 text-white">
                      {operatorCmp.rows.map((row) => (
                        <tr key={row.filename}>
                          <td className="max-w-52 truncate px-2.5 py-1.5" title={row.filename}>{row.filename}</td>
                          <td className="px-2.5 py-1.5">{fmt(row.area_a_mm2, 1)}</td>
                          <td className="px-2.5 py-1.5">{fmt(row.area_b_mm2, 1)}</td>
                          <td className="px-2.5 py-1.5">{row.diff_pct > 0 ? '+' : ''}{fmt(row.diff_pct, 2)}%</td>
                          <td className="px-2.5 py-1.5">{row.dice != null ? fmt(row.dice, 3) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 2. ПЕЧАТНАЯ РАМКА PDF */}
        {page === 'print' && (
          <>
            <p className="text-xs text-lab-text/80">
              Распечатайте лист в масштабе <strong className="text-white">100%</strong> без подгонки по странице и
              проверьте контрольный отрезок 50 мм линейкой. При съёмке в кадре должны быть видны все четыре угловые метки.
            </p>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PAPER_SIZES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={paper === p.id}
                  onClick={() => setPaper(p.id)}
                  className={cn(
                    'flex flex-col items-start border px-3 py-2.5 text-left transition-colors',
                    paper === p.id
                      ? 'border-lab-blue bg-lab-blue/22 text-white shadow-[0_0_16px_rgba(81,112,255,.28)]'
                      : 'border-lab-sky/30 bg-[#070918] text-lab-text/80 hover:border-lab-sky/60 hover:text-white',
                  )}
                >
                  <span className="text-sm font-semibold">{p.id}</span>
                  <span className="text-[11px] text-lab-text/65 tabular-nums">{p.dims}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-lab-sky/20 pt-4">
              <button
                type="button"
                role="switch"
                aria-checked={grid}
                onClick={() => setGrid((v) => !v)}
                className={cn(
                  'flex h-9 items-center gap-2 border px-3 text-xs font-medium transition-colors',
                  grid
                    ? 'border-lab-blue/70 bg-lab-blue/18 text-white'
                    : 'border-lab-sky/30 bg-[#070918] text-lab-text/70 hover:border-lab-sky/60',
                )}
              >
                <Grid3X3 className="size-3.5 text-lab-sky" aria-hidden="true" />
                <span>Добавить миллиметровую сетку 1 мм</span>
              </button>

              <a
                download
                href={api.frame(paper, grid)}
                className="flex h-9 items-center gap-2 bg-lab-blue px-4 font-mono text-xs font-semibold tracking-[.06em] text-white shadow-[0_0_18px_rgba(81,112,255,.4)] hover:brightness-110"
              >
                <Download className="size-4" aria-hidden="true" />
                <span>СКАЧАТЬ PDF ({paper})</span>
              </a>
            </div>
          </>
        )}

        {/* 3. КАЛИБРОВКА И ЭТАЛОН */}
        {current && page === 'scale' && (
          <>
            {/* Текущее состояние калибровки */}
            <div className="flex flex-col gap-2 border border-lab-sky/25 bg-[#070918] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-lab-text/65">Текущий эталон</div>
                  <div className="text-sm font-semibold text-white">
                    {scale ? REFERENCE_TITLES[reference] : 'Масштаб не задан'}
                  </div>
                </div>
                {scale && (
                  <div className="border border-lab-blue/50 bg-lab-blue/15 px-2.5 py-1 font-mono text-xs font-semibold text-[#B8CCFF] tabular-nums">
                    {fmt(scale.ppm, 2)} пикс/мм
                  </div>
                )}
              </div>

              {(cal?.label || cal?.steps || cal?.segment_mm) && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-lab-text/75 tabular-nums">
                  {cal?.segment_mm && <span>Длина шкалы: {formatLengthMm(cal.segment_mm)}</span>}
                  {cal?.steps && cal?.pitch_mm && (
                    <span>
                      Делений: {cal.steps} × {fmt(cal.pitch_mm, cal.pitch_mm % 1 ? 2 : 0)} мм
                    </span>
                  )}
                  {cal?.label && <span>Распознана подпись: «{cal.label}»</span>}
                  {cal?.perspective_used && <span className="text-lab-sky">Учтён наклон камеры</span>}
                </div>
              )}

              {current.morePages && (
                <p className="text-xs text-lab-warn">Многостраничный TIFF: открыта первая страница.</p>
              )}

              {scale?.warnings.map((w) => (
                <p key={w.code} className="border-l-2 border-lab-warn/70 pl-2.5 text-xs text-lab-warn/90">
                  {w.message}
                </p>
              ))}
            </div>

            {/* Автопоиск эталона */}
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold tracking-[.08em] text-lab-sky uppercase">Найти эталон автоматически</h3>
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-lab-text/70">Шаг сетки / линейки:</span>
                  <div className="flex border border-lab-sky/35">
                    {PITCH_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => setPitch(p.value)}
                        aria-pressed={pitch.trim() === p.value}
                        className={cn(
                          'h-7 px-2 text-[11px] font-medium transition-colors',
                          pitch.trim() === p.value
                            ? 'bg-lab-blue text-white'
                            : 'text-lab-text/75 hover:bg-lab-blue/15 hover:text-white',
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <input
                    aria-label="Шаг сетки или линейки, мм"
                    inputMode="decimal"
                    placeholder="мм"
                    value={pitch}
                    onChange={(e) => setPitch(e.target.value)}
                    className="h-7 w-14 border border-lab-sky/35 bg-[#060817] px-2 text-right text-xs font-medium text-white tabular-nums outline-none focus:border-lab-blue"
                  />
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                {([
                  {
                    kind: 'grid' as const,
                    title: 'Миллиметровка / сетка',
                    desc: 'Автопоиск линий сетки и коррекция наклона',
                    icon: <Grid3X3 className="size-4 text-lab-sky" aria-hidden="true" />,
                  },
                  {
                    kind: 'ruler' as const,
                    title: 'Метрическая линейка',
                    desc: 'Поиск штрихов и чтение цифр на шкале',
                    icon: <Ruler className="size-4 text-lab-sky" aria-hidden="true" />,
                  },
                  {
                    kind: 'scale_bar' as const,
                    title: 'Плашка микроскопа',
                    desc: 'Полоса с подписью нм, мкм или мм',
                    icon: <Microscope className="size-4 text-lab-sky" aria-hidden="true" />,
                  },
                  {
                    kind: 'frame' as const,
                    title: 'Печатная рамка PDF',
                    desc: 'Четыре угловые метки формата A5–A3',
                    icon: <Frame className="size-4 text-lab-sky" aria-hidden="true" />,
                  },
                ] as const).map((item) => (
                  <button
                    key={item.kind}
                    type="button"
                    disabled={busy}
                    onClick={() => detect(item.kind)}
                    className="flex items-start gap-3 border border-lab-sky/30 bg-[#070918] p-3 text-left transition-colors hover:border-lab-blue hover:bg-lab-blue/14 disabled:opacity-45"
                  >
                    <span className="mt-0.5 shrink-0">{item.icon}</span>
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-white">{item.title}</span>
                      <span className="block text-[11px] text-lab-text/65">{item.desc}</span>
                    </span>
                  </button>
                ))}
              </div>

              {/* Ручные инструменты редактора */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-lab-text/65">Или вручную на фото:</span>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    onSelectTool('marker')
                  }}
                  className="flex h-8 items-center gap-1.5 border border-lab-sky/40 bg-[#070918] px-3 text-xs font-medium text-white hover:border-lab-blue hover:bg-lab-blue/15"
                >
                  <Square className="size-3.5 text-lab-sky" aria-hidden="true" />
                  Квадрат (E)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    onSelectTool('segment')
                  }}
                  className="flex h-8 items-center gap-1.5 border border-lab-sky/40 bg-[#070918] px-3 text-xs font-medium text-white hover:border-lab-blue hover:bg-lab-blue/15"
                >
                  <Ruler className="size-3.5 text-lab-sky" aria-hidden="true" />
                  Отрезок (S)
                </button>
                <button
                  type="button"
                  onClick={() => setPage('print')}
                  className="ml-auto flex h-8 items-center gap-1.5 text-xs font-medium text-lab-sky hover:text-white"
                >
                  <Printer className="size-3.5" aria-hidden="true" />
                  Скачать рамку PDF
                </button>
              </div>
            </div>

            {/* Пресеты оптики */}
            <div className="flex flex-col gap-2.5 border-t border-lab-sky/20 pt-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold tracking-[.08em] text-lab-sky uppercase">Пресеты оптики</h3>
                <span className="text-[11px] text-lab-text/55">Для съёмки со штатива или микроскопа</span>
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  maxLength={80}
                  placeholder="Название установки (например, Микроскоп 10×)"
                  aria-label="Название установки"
                  value={presetInputName}
                  onChange={(e) => setPresetInputName(e.target.value)}
                  className="h-8 min-w-[210px] flex-1 border border-lab-sky/35 bg-[#060817] px-2.5 text-xs text-white outline-none placeholder:text-lab-text/40 focus:border-lab-blue"
                />
                <button
                  type="button"
                  disabled={!scale || !presetInputName.trim() || presets.some((p) => p.name === presetInputName.trim())}
                  onClick={() => {
                    const trimmed = presetInputName.trim()
                    savePresets([
                      ...presets,
                      { name: trimmed, width: current.width, height: current.height, px_per_mm: scale!.ppm },
                    ])
                    setPresetName(trimmed)
                    setPresetInputName('')
                    toast.success(`Пресет «${trimmed}» сохранён`)
                  }}
                  className="h-8 border border-lab-blue/70 bg-lab-blue/20 px-3 text-xs font-semibold text-white hover:bg-lab-blue/35 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Сохранить текущий
                </button>
              </div>

              {presets.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {presets.map((p) => {
                    const sameRes = p.width === current.width && p.height === current.height
                    return (
                      <div
                        key={p.name}
                        className="flex items-center justify-between gap-2 border border-lab-sky/22 bg-[#070918] px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-white">{p.name}</div>
                          <div className="text-[11px] text-lab-text/60 tabular-nums">
                            {fmt(p.px_per_mm, 2)} пикс/мм · {p.width} × {p.height} px
                            {!sameRes && <span className="ml-1.5 text-lab-warn">(другое разрешение)</span>}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy || !sameRes}
                            onClick={() =>
                              void run(async () => {
                                replace(await api.preset(current.serverId!, p))
                                toast.success(`Применён пресет «${p.name}»`)
                                close()
                              })
                            }
                            className="h-7 border border-lab-blue/70 bg-lab-blue/18 px-2.5 text-[11px] font-semibold text-white hover:bg-lab-blue/32 disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            Применить
                          </button>
                          <button
                            type="button"
                            aria-label={`Удалить пресет ${p.name}`}
                            onClick={() => {
                              savePresets(presets.filter((x) => x.name !== p.name))
                              if (presetName === p.name) setPresetName('')
                            }}
                            className="flex size-7 items-center justify-center border border-lab-sky/30 text-lab-text/65 hover:border-lab-red hover:text-white"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Дополнительные действия с кадром */}
            <div className="flex flex-wrap items-center gap-2 border-t border-lab-sky/20 pt-3.5 text-xs">
              {cal?.perspective_used && (
                <a
                  href={api.rectify(current.serverId!)}
                  download="top-view.png"
                  className="flex h-8 items-center gap-1.5 border border-lab-sky/35 bg-[#070918] px-3 text-lab-text hover:border-lab-sky hover:text-white"
                >
                  <Download className="size-3.5 text-lab-sky" aria-hidden="true" />
                  Вид сверху (PNG)
                </a>
              )}
              <a
                href={api.original(current.serverId!)}
                download
                className="flex h-8 items-center gap-1.5 border border-lab-sky/35 bg-[#070918] px-3 text-lab-text hover:border-lab-sky hover:text-white"
              >
                <FileDown className="size-3.5 text-lab-sky" aria-hidden="true" />
                Скачать оригинал
              </a>
              {scale && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      replace(await api.clearCalibration(current.serverId!))
                      close()
                    })
                  }
                  className="ml-auto flex h-8 items-center gap-1.5 border border-lab-red/50 px-3 text-[#FFB3BF] hover:bg-lab-red/18 disabled:opacity-45"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Сбросить эталон
                </button>
              )}
            </div>
          </>
        )}

        {/* 4. ПАКЕТНАЯ ОБРАБОТКА СЕРИИ */}
        {page === 'batch' && (
          <>
            {/* Область действия */}
            <div className="flex flex-wrap items-center justify-between gap-2 border border-lab-sky/25 bg-[#070918] px-3 py-2 text-xs">
              <span className="text-lab-text/75">Папка для обработки:</span>
              <div className="flex border border-lab-sky/35">
                <button
                  type="button"
                  aria-pressed={!recursive}
                  onClick={() => setRecursive(false)}
                  className={cn(
                    'h-7 px-2.5 text-[11px] font-medium transition-colors',
                    !recursive ? 'bg-lab-blue text-white' : 'text-lab-text/75 hover:text-white',
                  )}
                >
                  Текущая ({folderItems.length})
                </button>
                <button
                  type="button"
                  aria-pressed={recursive}
                  onClick={() => setRecursive(true)}
                  className={cn(
                    'h-7 px-2.5 text-[11px] font-medium transition-colors',
                    recursive ? 'bg-lab-blue text-white' : 'text-lab-text/75 hover:text-white',
                  )}
                >
                  С подпапками ({recursiveItems.length})
                </button>
              </div>
            </div>

            {/* Шаг 1: Примеры */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex size-5 items-center justify-center bg-lab-blue font-mono text-[11px] font-semibold text-white">
                    1
                  </span>
                  <h3 className="text-xs font-semibold tracking-[.06em] text-white uppercase">
                    Обучающие примеры ({training.length} из 3)
                  </h3>
                </div>
                <span className="text-[11px] text-lab-text/60">Уже размеченные кадры сохранятся</span>
              </div>

              {choices.length === 0 ? (
                <div className="border border-dashed border-lab-sky/35 bg-[#070918] p-4 text-xs text-lab-text/75">
                  В этой папке пока нет размеченных кадров. Обведите объект на 1–3 характерных снимках инструментом
                  «Авто» (W) или «Область» (A), затем откройте «Серия» — алгоритм перенесёт выделение на остальные кадры.
                </div>
              ) : (
                <div className="grid max-h-44 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2">
                  {choices.map((p) => {
                    const checked = examples.includes(p.serverId!)
                    const disabled = training.length >= 3 && !checked
                    const total = totalsOf(p)
                    const formatted = scaleOf(p) && total.count ? formatAreaMm2(total.mm2) : null
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={disabled}
                        aria-pressed={checked}
                        onClick={() =>
                          setExamples((prev) =>
                            checked ? prev.filter((id) => id !== p.serverId) : [...prev, p.serverId!],
                          )
                        }
                        className={cn(
                          'flex items-center gap-2.5 border p-1.5 text-left transition-colors disabled:opacity-40',
                          checked
                            ? 'border-lab-blue bg-lab-blue/18 text-white'
                            : 'border-lab-sky/25 bg-[#070918] text-lab-text/80 hover:border-lab-sky/55',
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-4 shrink-0 items-center justify-center border',
                            checked ? 'border-lab-blue bg-lab-blue text-white' : 'border-lab-sky/50',
                          )}
                        >
                          {checked && <Check className="size-3" strokeWidth={3} />}
                        </span>
                        <img
                          src={api.preview(p.serverId!)}
                          loading="lazy"
                          alt=""
                          className="h-9 w-11 shrink-0 bg-lab-bg object-contain"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{p.name}</span>
                          {formatted && (
                            <span className="block text-[10.5px] text-lab-text/65 tabular-nums">
                              {formatted.value} {formatted.unit}
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Шаг 2: Масштаб (опционально) */}
            {presets.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex size-5 items-center justify-center bg-lab-blue/70 font-mono text-[11px] font-semibold text-white">
                    2
                  </span>
                  <h3 className="text-xs font-semibold tracking-[.06em] text-white uppercase">
                    Масштаб для серии (опционально)
                  </h3>
                </div>
                <select
                  aria-label="Пресет оптики"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  className="h-9 border border-lab-sky/35 bg-[#060817] px-2.5 text-xs text-white outline-none focus:border-lab-blue"
                >
                  <option value="">Оставить индивидуальный эталон каждого кадра</option>
                  {presets.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.width} × {p.height} px)
                    </option>
                  ))}
                </select>
                {selectedPreset && (
                  <p className="text-xs text-lab-warn">
                    Пресет «{selectedPreset.name}» заменит калибровку на {targets.length} кадрах с подходящим разрешением.
                  </p>
                )}
              </div>
            )}

            {/* Протоколы */}
            <details className="border border-lab-sky/22 bg-[#070918]/75 px-3 py-2 text-xs">
              <summary className="flex cursor-pointer items-center gap-2 font-medium text-lab-text/85 select-none">
                <Bookmark className="size-3.5 text-lab-sky" aria-hidden="true" />
                <span>Сохранённые протоколы ({protocols.length})</span>
              </summary>
              <div className="mt-3 flex flex-col gap-2.5">
                {protocols.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {protocols.map((protocol) => (
                      <div
                        key={protocol.name}
                        className="flex items-center justify-between gap-2 border border-lab-sky/20 bg-[#0A0D22] px-2.5 py-1.5"
                      >
                        <span className="truncate font-medium text-white">
                          {protocol.name}
                          <span className="ml-2 text-[11px] font-normal text-lab-text/60">
                            примеров: {protocol.examples.length}
                            {protocol.preset ? `, оптика «${protocol.preset.name}»` : ''}
                          </span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => applyProtocol(protocol)}
                            className="h-7 border border-lab-blue/65 bg-lab-blue/18 px-2.5 text-[11px] font-semibold text-white hover:bg-lab-blue/30"
                          >
                            Загрузить
                          </button>
                          <button
                            type="button"
                            aria-label={`Удалить протокол ${protocol.name}`}
                            onClick={() => saveProtocols(protocols.filter((p) => p !== protocol))}
                            className="flex size-7 items-center justify-center border border-lab-sky/30 text-lab-text/65 hover:border-lab-red hover:text-white"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <input
                    maxLength={80}
                    aria-label="Название протокола"
                    placeholder="Сохранить текущий набор как протокол…"
                    value={protocolName}
                    onChange={(e) => setProtocolName(e.target.value)}
                    className="h-8 min-w-[200px] flex-1 border border-lab-sky/35 bg-[#060817] px-2.5 text-xs text-white outline-none placeholder:text-lab-text/40 focus:border-lab-blue"
                  />
                  <button
                    type="button"
                    disabled={
                      !training.length || !protocolName.trim() || protocols.some((p) => p.name === protocolName.trim())
                    }
                    onClick={() => {
                      const trimmed = protocolName.trim()
                      saveProtocols([
                        ...protocols,
                        { name: trimmed, examples: training.map((p) => p.serverId!), preset: selectedPreset },
                      ])
                      toast.success(`Протокол «${trimmed}» сохранён`)
                    }}
                    className="h-8 border border-lab-sky/45 px-3 text-xs font-medium text-white hover:border-lab-blue hover:bg-lab-blue/18 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Сохранить
                  </button>
                </div>
              </div>
            </details>

            {/* Шаг 3: Запуск и проверка */}
            <div className="flex flex-col gap-3 border-t border-lab-sky/20 pt-3.5">
              <div className="text-xs text-lab-text/75">
                К обработке: <strong className="text-white">{targets.length}</strong>{' '}
                {skippedMeasured > 0 && (
                  <span className="text-lab-text/60">(уже размечено и пропущено: {skippedMeasured})</span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || running || !targets.length || (!training.length && !selectedPreset)}
                  onClick={startBatch}
                  className="flex h-9 items-center gap-2 bg-lab-blue px-4 font-mono text-xs font-semibold tracking-[.06em] text-white shadow-[0_0_18px_rgba(81,112,255,.4)] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                >
                  {running ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Layers className="size-4" aria-hidden="true" />}
                  <span>ОБРАБОТАТЬ ({targets.length})</span>
                </button>

                <button
                  type="button"
                  disabled={!items.length}
                  onClick={() => beginReview(items.map((p) => p.serverId!))}
                  className="flex h-9 items-center gap-1.5 border border-lab-sky/45 bg-[#070918] px-3.5 text-xs font-medium text-white hover:border-lab-blue hover:bg-lab-blue/15 disabled:opacity-40"
                >
                  <ListChecks className="size-4 text-lab-sky" aria-hidden="true" />
                  <span>Проверить папку ({items.length})</span>
                </button>

                {jobId && (
                  <button
                    type="button"
                    onClick={() => api.batch(jobId, true).catch((e) => setError(e.message))}
                    className="ml-auto h-9 border border-lab-red/65 bg-lab-red/15 px-3 text-xs font-semibold text-[#FFB3BF] hover:bg-lab-red/28"
                  >
                    Остановить
                  </button>
                )}
              </div>

              {job && (
                <div className="flex flex-col gap-2 border border-lab-sky/25 bg-[#070918] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-white tabular-nums">
                    <span>
                      {running ? 'Обработка серии…' : job.state === 'cancelled' ? 'Остановлено' : 'Готово'}
                    </span>
                    <span>
                      {job.done} / {job.total}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden bg-lab-blue/20">
                    <div
                      className="h-full bg-lab-blue transition-[width] duration-300"
                      style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }}
                    />
                  </div>
                  {Object.entries(job.errors).length > 0 && (
                    <div className="flex max-h-24 flex-col gap-1 overflow-y-auto text-xs text-lab-warn">
                      {Object.entries(job.errors).map(([id, message]) => (
                        <div key={id}>
                          {photos.find((p) => p.serverId === id)?.name ?? id}: {message}
                        </div>
                      ))}
                    </div>
                  )}
                  {!!job.updated.length && !running && (
                    <button
                      type="button"
                      onClick={() => beginReview(job.updated)}
                      className="mt-1 flex h-8 items-center justify-center gap-1.5 bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <ListChecks className="size-4" aria-hidden="true" />
                      <span>Проверить обработанные ({job.updated.length})</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* 5. ПРИЧИНА ОТКЛОНЕНИЯ */}
        {page === 'reject' && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (reason.trim()) decide('rejected')
            }}
          >
            <div className="flex flex-wrap gap-1.5">
              {REJECT_REASONS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setReason(chip)}
                  className={cn(
                    'h-7 border px-2.5 text-xs transition-colors',
                    reason === chip
                      ? 'border-lab-red bg-lab-red/22 text-white'
                      : 'border-lab-sky/30 bg-[#070918] text-lab-text/80 hover:border-lab-sky',
                  )}
                >
                  {chip}
                </button>
              ))}
            </div>
            <input
              aria-label="Причина отклонения"
              placeholder="Укажите причину отклонения…"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="h-9 border border-lab-sky/40 bg-[#060817] px-3 text-xs text-white outline-none placeholder:text-lab-text/40 focus:border-lab-red"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                className="h-9 border border-lab-sky/35 px-3 text-xs text-lab-text hover:text-white"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={busy || !reason.trim()}
                className="h-9 bg-lab-red px-4 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-40"
              >
                Отклонить и продолжить
              </button>
            </div>
          </form>
        )}

        {busy && (
          <div role="status" className="flex items-center gap-2 text-xs text-lab-sky">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            <span>Выполняется обработка…</span>
          </div>
        )}

        {error && (
          <div role="alert" className="border border-lab-warn/60 bg-lab-warn/12 px-3 py-2 text-xs text-lab-warn">
            {error}
          </div>
        )}
      </div>
    </dialog>
  )

  return {
    openPage,
    batchRunning: running,
    batchProgress,
    reviewBanner,
    dialog,
  }
}

function renderStatTile(label: string, value: string, hint?: string) {
  return (
    <div className="border border-lab-sky/25 bg-[#070918] px-3 py-2">
      <div className="text-[10.5px] text-lab-text/65">{label}</div>
      <div className="mt-0.5 text-base font-semibold text-white tabular-nums">{value}</div>
      {hint && <div className="text-[10px] text-lab-text/50">{hint}</div>}
    </div>
  )
}
