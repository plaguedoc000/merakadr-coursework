import { useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Grid3X3,
  Layers,
  ListChecks,
  Printer,
  Ruler,
  ScanLine,
  Shapes,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { api, type ApiImage, type Batch, type Optics, type Reference, type Review } from '@/lib/api'
import { scaleOf, totalsOf } from '@/lib/measure'
import { fmt } from '@/lib/format'
import type { Photo } from '@/lib/types'
import { Morphometry } from './Morphometry'

const referenceNames = {
  grid: 'Сетка',
  ruler: 'Линейка',
  scale_bar: 'Плашка',
  frame: 'Рамка',
  preset: 'Оптика',
  square: 'Квадрат',
  segment: 'Отрезок',
}
const decisions = { approved: 'Подтверждён', rejected: 'Отклонён', pending: 'На проверке' }
const pending = (job: Batch) => ['queued', 'running', 'stopping'].includes(job.state)
type Protocol = { name: string; examples: string[]; preset?: Optics }
type Page = 'scale' | 'metrics' | 'batch' | 'reject' | 'print'

type Props = {
  group: string
  folder: string
  photos: Photo[]
  active: Photo | null
  flush: () => Promise<void>
  replace: (image: ApiImage) => void
  onReview: (id: string, review: Review) => void
  open: (photo: Photo) => void
}

function loadSaved<T>(key: string): T[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(data) ? data : []
  } catch {
    return []
  }
}

export default function Laboratory({ group, folder, photos, active, replace, onReview, flush, open }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [page, setPage] = useState<Page>('scale')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pitch, setPitch] = useState('')
  const [paper, setPaper] = useState('A4')
  const [grid, setGrid] = useState(true)
  const presetKey = 'merakadr-optics-' + group
  const jobKey = 'merakadr-batch-' + group
  const protocolKey = 'merakadr-protocols-' + group
  const [protocols, setProtocols] = useState(() => loadSaved<Protocol>(protocolKey))
  const [protocolName, setProtocolName] = useState('')
  const [presets, setPresets] = useState(() => loadSaved<Optics>(presetKey))
  const [name, setName] = useState('')
  const [presetName, setPresetName] = useState('')
  const [examples, setExamples] = useState<string[]>([])
  const [recursive, setRecursive] = useState(false)
  const [queue, setQueue] = useState<string[] | null>(null)
  const [reason, setReason] = useState('')
  const [jobId, setJobId] = useState(() => sessionStorage.getItem(jobKey))
  const [job, setJob] = useState<Batch | null>(null)
  const latestReplace = useRef(replace)
  useEffect(() => {
    latestReplace.current = replace
  }, [replace])

  const current = active?.serverId ? active : null
  const scale = current && scaleOf(current)
  const cal = current?.server?.calibration
  const reference = cal?.reference ?? cal?.kind ?? 'square'
  const selectedPreset = presets.find((p) => p.name === presetName)
  const items = photos
    .filter(
      (p) =>
        p.serverId && (p.folderPath === folder || (recursive && (!folder || p.folderPath.startsWith(folder + '/')))),
    )
    .sort((a, b) => (a.folderPath + '/' + a.name).localeCompare(b.folderPath + '/' + b.name, 'ru', { numeric: true }))
  const training = photos.filter((p) => p.areas.length && examples.includes(p.serverId!))
  const choices = [...training.filter((p) => !items.includes(p)), ...items.filter((p) => p.areas.length)]
  const targets = items.filter((p) => !training.length || !p.areas.length)
  const byId = new Map(photos.map((p) => [p.serverId, p]))
  const frames = queue ? queue.map((id) => byId.get(id)).filter((p): p is Photo => !!p) : []
  const index = frames.findIndex((p) => p.id === current?.id)
  const isReviewing = index >= 0
  const running = !!jobId
  const status = current?.review
  const area = current && totalsOf(current).mm2
  const previous = index > 0 && totalsOf(frames[index - 1]).mm2
  const jump = previous && area && (area / previous > 1.5 || area / previous < 0.5)

  function show(next: Page) {
    setError('')
    if (next === 'scale') setPitch('')
    if (next === 'batch') {
      setRecursive(false)
      setExamples(current?.areas.length ? [current.serverId!] : [])
    }
    if (next === 'reject') setReason(status?.reason ?? '')
    setPage(next)
    ref.current?.showModal()
  }
  function close() {
    ref.current?.close()
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await flush()
      await action()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Не удалось сохранить'
      if (ref.current?.open) setError(message)
      else toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  function detect(kind: Reference) {
    if (!current) return
    void run(async () => {
      const step = Number(pitch.replace(',', '.'))
      const usePitch = pitch.trim() !== '' && (kind === 'grid' || kind === 'ruler')
      if (usePitch && !(step >= 0.5 && step <= 100)) throw new Error('Шаг от 0,5 до 100 мм')
      const img = await api.reference(current.serverId!, kind, usePitch ? step : undefined)
      replace(img)
      toast.success(referenceNames[kind] + ' · ' + fmt(img.calibration!.px_per_mm, 3) + ' пикс/мм')
      close()
    })
  }

  function savePresets(next: Optics[]) {
    try {
      localStorage.setItem(presetKey, JSON.stringify(next))
      setPresets(next)
    } catch {
      setError('Браузер запретил запись. Проверьте локальное хранилище.')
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
    if (ids.some((id) => !photos.some((p) => p.serverId === id && p.areas.length))) {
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
      setError('Пресет изменён или удалён. Выберите оптику и сохраните новый протокол.')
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

  function move(delta: number) {
    if (frames.length) open(frames[(index + delta + frames.length) % frames.length])
  }

  function decide(decision: Review['status']) {
    if (!current) return
    void run(async () => {
      const review = await api.review(current.serverId!, decision, reason)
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
      else if (e.code === 'KeyN') show('reject')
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
        if (pending(update)) {
          timer = window.setTimeout(refresh, 850)
          return
        }
        // Итоги забираем ограниченными порциями, не перегружая очередь HTTP браузера.
        for (let i = 0; i < update.updated.length; i += 6) {
          const images = await Promise.allSettled(update.updated.slice(i, i + 6).map((id) => api.getImage(id)))
          if (cancelled) return
          for (const result of images) if (result.status === 'fulfilled') latestReplace.current(result.value)
        }
        if (Object.keys(update.errors).length) toast.warning('Есть пропуски. Откройте «Серия» для проверки.')
        else toast.success('Обработано кадров — ' + update.updated.length)
      } catch (e) {
        if (!cancelled) toast.error(e instanceof Error ? e.message : 'Ошибка очереди')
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

  function start() {
    void run(async () => {
      const { id } = await api.startBatch(
        targets.map((p) => p.serverId!),
        training.map((p) => p.serverId!),
        selectedPreset,
      )
      setJob(null)
      setJobId(id)
      sessionStorage.setItem(jobKey, id)
      close()
    })
  }

  const presetPicker = (
    <select aria-label="Пресет оптики" value={presetName} onChange={(e) => setPresetName(e.target.value)}>
      <option value="">Сохранить масштаб каждого кадра</option>
      {presets.map((p) => (
        <option key={p.name} value={p.name}>
          {p.name} · {p.width} × {p.height}
        </option>
      ))}
    </select>
  )

  return (
    <>
      <div className="lab-actions flex shrink-0 items-center gap-1 overflow-x-auto border-b border-lab-sky/20 px-2 py-1 text-xs lg:px-7 lg:py-2">
        {current && (
          <>
            <button onClick={() => show('scale')}>
              <ScanLine size={15} />
              Масштаб
              {scale && (
                <span className="hidden text-[#9bb8ff] sm:inline">
                  {referenceNames[reference]} · {fmt(scale.ppm, 2)} пикс/мм
                </span>
              )}
            </button>
            <button onClick={() => show('metrics')}>
              <Shapes size={15} />
              Метрики
            </button>
          </>
        )}
        {(current || folder) && (
          <button onClick={() => show('batch')}>
            <Layers size={15} />
            Серия
            {running && <span role="status">{job ? job.done + '/' + job.total : '…'}</span>}
          </button>
        )}
        {current && !isReviewing && (
          <button onClick={() => beginReview(items.map((p) => p.serverId!))} title="Проверка серии">
            <ListChecks size={15} />
            <span className="hidden sm:inline">Проверить</span>
          </button>
        )}
        <button onClick={() => show('print')} title="Печатная рамка">
          <Printer size={15} />
          <span className={current ? 'hidden md:inline' : ''}>Рамка PDF</span>
        </button>
        {current && !isReviewing && (
          <span className="ml-auto hidden items-center gap-3 lg:flex">
            {current.format === 'TIFF' && (
              <span>
                TIFF · {current.bitDepth} бит{current.morePages && ' · страница 1'}
              </span>
            )}
            {status && <span>{decisions[status.status]}</span>}
            {cal?.pitch_mm && (
              <button className="text-lab-warn" onClick={() => show('scale')}>
                Шаг {fmt(cal.pitch_mm, 2)} мм
              </button>
            )}
            <a href={api.original(current.serverId!)} download>
              Оригинал
            </a>
          </span>
        )}
      </div>
      {isReviewing && current && (
        <div className="lab-actions flex shrink-0 items-center gap-1 overflow-x-auto bg-lab-blue/10 px-2 py-1 text-xs lg:px-7">
          <button onClick={() => move(-1)} aria-label="Предыдущий кадр">
            <ChevronLeft size={16} />
          </button>
          <span className="shrink-0">
            {index + 1} / {frames.length}
          </span>
          <button onClick={() => move(1)} aria-label="Следующий кадр">
            <ChevronRight size={16} />
          </button>
          <button disabled={busy || !scale || !area} onClick={() => decide('approved')}>
            Принять<span className="hidden sm:inline"> · Y</span>
          </button>
          <button disabled={busy} onClick={() => show('reject')}>
            Отклонить<span className="hidden sm:inline"> · N</span>
          </button>
          <button aria-label="Закрыть проверку" onClick={() => setQueue(null)}>
            <X size={15} />
          </button>
          <span>
            {decisions[status?.status ?? 'pending']} {status?.reason}
          </span>
          {status?.score != null && (
            <span className={status.score < 0.55 ? 'text-lab-warn' : 'text-lab-text/75'}>
              Сходство {fmt(status.score * 100, 0)}%
            </span>
          )}
          <span className="text-lab-warn">
            {!scale ? 'Нет масштаба' : jump ? 'Скачок площади' : job?.errors[current.serverId!]}
          </span>
        </div>
      )}

      <dialog ref={ref} className="lab-dialog lab-actions" aria-labelledby="lab-heading" onCancel={() => setError('')}>
        <header className="flex items-center justify-between border-b border-lab-sky/25 pb-3">
          <h2 className="text-lg font-semibold" id="lab-heading">
            {
              {
                scale: 'Калибровка',
                metrics: 'Морфометрия',
                batch: 'Обработка серии',
                reject: 'Отклонить кадр',
                print: 'Печатная рамка',
              }[page]
            }
          </h2>
          <button aria-label="Закрыть" onClick={close}>
            <X size={16} />
          </button>
        </header>
        {current && page === 'metrics' && <Morphometry key={current.id} photo={current} />}
        {page === 'print' && (
          <>
            <p>
              Печатайте в масштабе 100% и проверьте отрезок 50 мм линейкой. В кадре должны быть видны все четыре угловые
              метки.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <select aria-label="Формат бумаги" value={paper} onChange={(e) => setPaper(e.target.value)}>
                {['A5', 'A4', 'A3', 'Letter'].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <label>
                <input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Сетка 1 мм
              </label>
              <a className="primary" download href={api.frame(paper, grid)}>
                Скачать PDF
              </a>
            </div>
          </>
        )}
        {current && page === 'scale' && (
          <>
            <div>
              <h3>
                {scale ? referenceNames[reference] + ' · ' + fmt(scale.ppm, 4) + ' пикс/мм' : 'Масштаб ещё не задан'}
              </h3>
              {cal?.label && <p>Подпись · {cal.label}</p>}
              {current.morePages && <p className="text-lab-warn">Открыта только первая страница TIFF.</p>}
              {cal?.steps && (
                <p>
                  {cal.steps} делений по {fmt(cal.pitch_mm!, 3)} мм
                </p>
              )}
              {scale?.warnings.map((w) => (
                <p key={w.code} className="text-lab-warn">
                  {w.message}
                </p>
              ))}
            </div>
            <div>
              <h3>Найти эталон на снимке</h3>
              <label>
                Шаг сетки или линейки, мм{' '}
                <input className="w-20" inputMode="decimal" placeholder="Авто" value={pitch} onChange={(e) => setPitch(e.target.value)} />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                {(['grid', 'ruler', 'scale_bar', 'frame'] as const).map((kind) => (
                  <button disabled={busy} key={kind} onClick={() => detect(kind)}>
                    {kind === 'grid' ? <Grid3X3 size={15} /> : <Ruler size={15} />}
                    {referenceNames[kind]}
                  </button>
                ))}
              </div>
              <p>Без указанного шага для сетки принимается 1 мм. У линейки проверяйте распознанные цифры и цену деления.</p>
              <p>Для ручной калибровки выберите «Отрезок» в редакторе и протяните линию по шкале.</p>
            </div>
            <div>
              <h3>Оптика и установки</h3>
              <p>
                В этом браузере сохраняется постоянный масштаб. Для серии нужны те же разрешение, расстояние и
                увеличение.
              </p>
              <div className="my-2 flex flex-wrap gap-2">
                <input
                  maxLength={80}
                  placeholder="Название установки"
                  aria-label="Название установки"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button
                  disabled={!scale || !name.trim() || presets.some((p) => p.name === name.trim())}
                  onClick={() => {
                    savePresets([
                      ...presets,
                      { name: name.trim(), width: current.width, height: current.height, px_per_mm: scale!.ppm },
                    ])
                    setPresetName(name.trim())
                    setName('')
                  }}
                >
                  Сохранить пресет
                </button>
              </div>
              {!!presets.length && (
                <div className="flex flex-wrap gap-2">
                  {presetPicker}
                  <button
                    disabled={busy || !selectedPreset}
                    onClick={() =>
                      void run(async () => {
                        replace(await api.preset(current.serverId!, selectedPreset!))
                        close()
                      })
                    }
                  >
                    Применить
                  </button>
                  <button
                    disabled={!selectedPreset}
                    onClick={() => {
                      savePresets(presets.filter((p) => p.name !== presetName))
                      setPresetName('')
                    }}
                  >
                    Удалить пресет
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              {cal?.perspective_used && (
                <a href={api.rectify(current.serverId!)} download="top.png">
                  Вид сверху · PNG
                </a>
              )}
              <a href={api.original(current.serverId!)} download>
                Скачать оригинал
              </a>
              {scale && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      replace(await api.clearCalibration(current.serverId!))
                      close()
                    })
                  }
                >
                  Сбросить масштаб
                </button>
              )}
            </div>
          </>
        )}
        {page === 'batch' && (
          <>
            <label>
              <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} /> Включить
              подпапки · всего {items.length}
            </label>
            <div>
              <h3>Обучающие кадры · {training.length} из 3</h3>
              <p>
                Обведите объект на 1–3 фото. Внутри контура программа изучает цвет объекта, снаружи и в отверстиях —
                фон. Готовые контуры сохранятся.
              </p>
              <div className="mt-2 max-h-40 overflow-auto">
                {choices.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      checked={examples.includes(p.serverId!)}
                      disabled={training.length >= 3 && !examples.includes(p.serverId!)}
                      onChange={(e) =>
                        setExamples(
                          e.target.checked ? [...examples, p.serverId!] : examples.filter((i) => i !== p.serverId),
                        )
                      }
                    />
                    <img src={api.preview(p.serverId!)} loading="lazy" alt="" className="h-9 w-12 object-contain" />
                    <span className="truncate">
                      {p.folderPath && p.folderPath + '/'}
                      {p.name}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            {presets.length > 0 && (
              <div>
                <h3>Масштаб для серии</h3>
                {presetPicker}
                {selectedPreset && (
                  <p className="text-lab-warn">
                    Пресет заменит калибровку на {targets.length} кадрах с подходящим разрешением.
                  </p>
                )}
              </div>
            )}
            <details>
              <summary className="cursor-pointer">Протоколы обработки · {protocols.length}</summary>
              <p>
                Протокол использует текущие контуры учебных кадров, выбранную оптику и полный набор метрик. Его можно
                применить к другой папке этой библиотеки.
              </p>
              {protocols.map((protocol) => (
                <div key={protocol.name} className="my-2 flex flex-wrap gap-2">
                  <button onClick={() => applyProtocol(protocol)}>Выбрать · {protocol.name}</button>
                  <button
                    aria-label={'Удалить протокол ' + protocol.name}
                    onClick={() => saveProtocols(protocols.filter((p) => p !== protocol))}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              <div className="my-2 flex flex-wrap gap-2">
                <input
                  maxLength={80}
                  aria-label="Название протокола"
                  placeholder="Название протокола"
                  value={protocolName}
                  onChange={(e) => setProtocolName(e.target.value)}
                />
                <button
                  disabled={
                    !training.length || !protocolName.trim() || protocols.some((p) => p.name === protocolName.trim())
                  }
                  onClick={() =>
                    saveProtocols([
                      ...protocols,
                      { name: protocolName.trim(), examples: training.map((p) => p.serverId!), preset: selectedPreset },
                    ])
                  }
                >
                  Сохранить протокол
                </button>
              </div>
            </details>
            <div className="flex flex-wrap gap-2">
              <button
                className="primary"
                disabled={busy || running || !targets.length || (!training.length && !selectedPreset)}
                onClick={start}
              >
                Обработать · {targets.length}
              </button>
              <button disabled={!items.length} onClick={() => beginReview(items.map((p) => p.serverId!))}>
                Проверить папку
              </button>
              {jobId && (
                <button onClick={() => api.batch(jobId, true).catch((e) => setError(e.message))}>Остановить</button>
              )}
            </div>
            {job && (
              <div>
                <h3>
                  {running ? 'В работе' : job.state === 'cancelled' ? 'Остановлено' : 'Результаты'} · {job.done} /{' '}
                  {job.total}
                </h3>
                <progress value={job.done} max={job.total} className="w-full accent-lab-blue" />
                {Object.entries(job.errors).map(([id, message]) => (
                  <p key={id} className="text-lab-warn">
                    {photos.find((p) => p.serverId === id)?.name} {message}
                  </p>
                ))}
                {!!job.updated.length && !running && (
                  <button onClick={() => beginReview(job.updated)}>Проверить результаты</button>
                )}
              </div>
            )}
          </>
        )}
        {page === 'reject' && (
          <>
            <input
              aria-label="Причина отклонения"
              placeholder="Например, размытый кадр"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button disabled={busy || !reason.trim()} onClick={() => decide('rejected')}>
              Отклонить и продолжить
            </button>
          </>
        )}
        {busy && <p role="status">Обработка…</p>}
        {error && (
          <p role="alert" className="text-lab-warn">
            {error}
          </p>
        )}
      </dialog>
    </>
  )
}
