import { useEffect, useRef, useState } from 'react'
import { Archive, ChevronDown, Columns2, Download, FileDown, FileSpreadsheet, Images, Layers, Loader2, Printer } from 'lucide-react'
import AuthButton, { type AuthControlProps } from '@/components/AuthButton'
import Logo from '@/components/Logo'
import { cn } from '@/lib/utils'

type Props = AuthControlProps & {
  picking: boolean
  normalized: boolean
  hasPhotos: boolean
  hasActivePhoto?: boolean
  inFolder?: boolean
  comparableCount: number
  batchRunning?: boolean
  batchProgress?: string | null
  onOpenBatch?: () => void
  onOpenPrintFrame?: () => void
  onDownloadOriginal?: () => void
  onScale: () => void
  onSaveCsv: () => void
  onSaveXlsx?: () => void
  onOpenValidation?: () => void
  onSaveFiles: () => void
  onSaveZip: () => void
  offline?: boolean
}

// Шапка: логотип, меню «Сохранить», «Серия», «Масштабирование» и вход в аккаунт.
export default function AppHeader({
  auth,
  syncing,
  onLoginSuccess,
  onLogout,
  onSyncNow,
  picking,
  normalized,
  hasPhotos,
  hasActivePhoto = false,
  inFolder = false,
  comparableCount,
  batchRunning = false,
  batchProgress = null,
  onOpenBatch,
  onOpenPrintFrame,
  onDownloadOriginal,
  onScale,
  onSaveCsv,
  onSaveXlsx,
  onOpenValidation,
  onSaveFiles,
  onSaveZip,
  offline = false,
}: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  function choose(action: () => void) {
    setOpen(false)
    action()
  }

  const canOpenSaveMenu = hasPhotos || !!onOpenPrintFrame
  const showBatch = (hasPhotos || inFolder) && !!onOpenBatch && !picking

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-lab-sky/20 px-2.5 py-2 sm:px-3 lg:h-16 lg:gap-4 lg:px-7 lg:py-0">
      <Logo />

      <nav className="flex items-center gap-1.5 font-mono text-[11px] font-medium tracking-[.06em] sm:gap-2 sm:text-xs sm:tracking-[.08em]">
        {showBatch && (
          <button
            type="button"
            onClick={onOpenBatch}
            title="Пакетная обработка папки по 1–3 примерам и проверка результатов"
            className={cn(
              'flex h-9 items-center gap-1.5 border px-2 whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-lab-blue sm:px-3 lg:px-3.5',
              batchRunning
                ? 'border-lab-blue bg-lab-blue/22 text-white shadow-[0_0_14px_rgba(81,112,255,.35)]'
                : 'border-lab-sky/40 text-lab-text hover:border-lab-sky hover:bg-lab-blue/15 hover:text-white',
            )}
          >
            {batchRunning ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-lab-sky" aria-hidden="true" />
            ) : (
              <Layers className="size-3.5 shrink-0 text-lab-sky" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">СЕРИЯ</span>
            {batchProgress && (
              <span role="status" className="bg-lab-blue/40 px-1 text-[10px] font-semibold text-white tabular-nums">
                {batchProgress}
              </span>
            )}
          </button>
        )}

        <div ref={box} className="relative">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            disabled={!canOpenSaveMenu}
            aria-expanded={open}
            aria-haspopup="menu"
            title={hasPhotos ? 'Выгрузить таблицу CSV, фото, архив или печатную рамку PDF' : 'Скачать печатную рамку PDF'}
            className={cn(
              'flex h-9 items-center gap-1 border border-lab-sky/40 px-2 whitespace-nowrap transition-colors outline-none hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-40 sm:gap-1.5 sm:px-3 lg:px-3.5',
              open && 'border-lab-blue bg-lab-blue/15 text-white',
            )}
          >
            <Download className="hidden size-3.5 shrink-0 text-lab-sky sm:block" aria-hidden="true" />
            <span>СОХРАНИТЬ</span>
            <ChevronDown className={cn('size-3 shrink-0 text-lab-text/65 transition-transform sm:size-3.5', open && 'rotate-180')} aria-hidden="true" />
          </button>

          {open && (
            <div
              role="menu"
              className="absolute top-full right-0 z-50 mt-1.5 w-76 border border-[#3549A6] bg-[#0A0D22] p-1 shadow-[0_12px_36px_rgba(4,5,15,.92),0_0_24px_rgba(53,73,166,.3)]"
            >
              {hasPhotos && (
                <>
                  {onSaveXlsx && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => choose(onSaveXlsx)}
                      className="flex w-full items-start gap-2.5 border-b border-lab-sky/15 bg-lab-blue/10 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/22 focus-visible:bg-lab-blue/25"
                    >
                      <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-lab-sky" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold tracking-[.06em] text-white">ОТЧЁТ EXCEL (.XLSX)</span>
                        <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/70">
                          Динамика серий, график и лист валидации
                        </span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => choose(onSaveCsv)}
                    className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/18 focus-visible:bg-lab-blue/20"
                  >
                    <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-lab-sky" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold tracking-[.06em] text-white">ТАБЛИЦА CSV</span>
                      <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                        Площади, Ферет, форма и сигнал TIFF для Excel
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => choose(onSaveFiles)}
                    className="flex w-full items-start gap-2.5 border-t border-lab-sky/15 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-red/15 focus-visible:bg-lab-red/18"
                  >
                    <Images className="mt-0.5 size-4 shrink-0 text-lab-red" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold tracking-[.06em] text-white">ФОТО В МАСШТАБЕ (JPG / ZIP)</span>
                      <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                        {normalized ? 'Только приведённые к масштабу, с контурами и подписью' : 'Откалиброванные фото папки с контурами и подписью'}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => choose(onSaveZip)}
                    className="flex w-full items-start gap-2.5 border-t border-lab-sky/15 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/18 focus-visible:bg-lab-blue/20"
                  >
                    <Archive className="mt-0.5 size-4 shrink-0 text-lab-sky" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold tracking-[.06em] text-white">ПОЛНЫЙ АРХИВ (ZIP)</span>
                      <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                        CSV, JSON-отчёт и снимки с координатной сеткой 1 см
                      </span>
                    </span>
                  </button>
                </>
              )}

              {hasActivePhoto && onDownloadOriginal && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => choose(onDownloadOriginal)}
                  className={cn(
                    'flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/18 focus-visible:bg-lab-blue/20',
                    hasPhotos && 'border-t border-lab-sky/25',
                  )}
                >
                  <FileDown className="mt-0.5 size-4 shrink-0 text-lab-text/80" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold tracking-[.06em] text-white">ОРИГИНАЛ КАДРА</span>
                    <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                      Исходный файл без потерь (TIFF / JPG)
                    </span>
                  </span>
                </button>
              )}

              {hasPhotos && onOpenValidation && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => choose(onOpenValidation)}
                  className="flex w-full items-start gap-2.5 border-t border-lab-sky/15 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/18 focus-visible:bg-lab-blue/20"
                >
                  <Layers className="mt-0.5 size-4 shrink-0 text-lab-sky" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold tracking-[.06em] text-white">ПРОТОКОЛ ВАЛИДАЦИИ</span>
                    <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                      Аудит правок, ICC(2,1) и сравнение операторов
                    </span>
                  </span>
                </button>
              )}

              {onOpenPrintFrame && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => choose(onOpenPrintFrame)}
                  className={cn(
                    'flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors outline-none hover:bg-lab-blue/18 focus-visible:bg-lab-blue/20',
                    (hasPhotos || hasActivePhoto) && 'border-t border-lab-sky/15',
                  )}
                >
                  <Printer className="mt-0.5 size-4 shrink-0 text-lab-sky" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold tracking-[.06em] text-white">ПЕЧАТНАЯ РАМКА (PDF)</span>
                    <span className="block text-[11px] leading-snug font-normal tracking-normal text-lab-text/65">
                      Лист A5–A3 с угловыми метками для автокалибровки
                    </span>
                  </span>
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onScale}
          disabled={!hasPhotos && !picking}
          aria-pressed={picking}
          title="Приведение серии снимков к единому физическому масштабу (C)"
          className={cn(
            'flex h-9 items-center gap-1.5 border border-lab-blue px-2 shadow-[0_0_16px_rgba(81,112,255,.3)] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none sm:gap-2 sm:px-3 lg:px-3.5',
            picking || normalized ? 'bg-lab-blue text-white' : 'bg-lab-blue/14 text-lab-text hover:bg-lab-blue/25 hover:text-white',
          )}
        >
          <Columns2 className="hidden size-3.5 shrink-0 sm:block" aria-hidden="true" />
          <span className="sm:hidden">{normalized ? 'В МАСШТАБЕ' : 'МАСШТАБ'}</span>
          <span className="hidden sm:inline">{normalized ? 'В МАСШТАБЕ' : 'МАСШТАБИРОВАНИЕ'}</span>
          {comparableCount > 0 && !normalized && (
            <span className="flex h-4 min-w-4 items-center justify-center bg-lab-blue/40 px-1 text-[10px] font-semibold text-white">
              {comparableCount}
            </span>
          )}
        </button>

        {offline ? (
          <span
            title="Сервер запущен локально на этом компьютере. Все фотографии и расчёты хранятся только на вашем диске."
            className="hidden h-9 items-center border border-emerald-500/45 bg-emerald-500/12 px-2.5 text-[10.5px] font-semibold tracking-[.06em] whitespace-nowrap text-emerald-300 md:flex"
          >
            ЛОКАЛЬНО · БЕЗ ОБЛАКА
          </span>
        ) : (
          <AuthButton auth={auth} syncing={syncing} onLoginSuccess={onLoginSuccess} onLogout={onLogout} onSyncNow={onSyncNow} />
        )}
      </nav>
    </header>
  )
}
