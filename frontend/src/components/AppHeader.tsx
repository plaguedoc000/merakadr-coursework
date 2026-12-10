import { useEffect, useRef, useState } from 'react'
import { Archive, ChevronDown, Columns2, Download, FileSpreadsheet, Images } from 'lucide-react'
import AuthButton, { type AuthControlProps } from '@/components/AuthButton'
import Logo from '@/components/Logo'
import { cn } from '@/lib/utils'

type Props = AuthControlProps & {
  picking: boolean
  normalized: boolean
  hasPhotos: boolean
  comparableCount: number
  onScale: () => void
  onSaveCsv: () => void
  onSaveFiles: () => void
  onSaveZip: () => void
}

// Шапка: логотип, выпадающее меню «Сохранить», кнопка «Масштабирование» и вход в аккаунт.
export default function AppHeader({
  auth,
  syncing,
  onLoginSuccess,
  onLogout,
  onSyncNow,
  picking,
  normalized,
  hasPhotos,
  comparableCount,
  onScale,
  onSaveCsv,
  onSaveFiles,
  onSaveZip,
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

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-lab-sky/20 px-2.5 py-2 sm:px-3 lg:h-16 lg:gap-4 lg:px-7 lg:py-0">
      <Logo />

      <nav className="flex items-center gap-1.5 font-mono text-[11px] font-medium tracking-[.06em] sm:gap-2 sm:text-xs sm:tracking-[.08em]">
        <div ref={box} className="relative">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            disabled={!hasPhotos}
            aria-expanded={open}
            aria-haspopup="menu"
            title={hasPhotos ? 'Выгрузить таблицу CSV, фото в масштабе или полный архив ZIP' : 'Добавьте фото, чтобы сохранить результаты'}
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
              className="absolute top-full right-0 z-50 mt-1.5 w-72 border border-[#3549A6] bg-[#0A0D22] p-1 shadow-[0_12px_36px_rgba(4,5,15,.92),0_0_24px_rgba(53,73,166,.3)]"
            >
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
                    Площади и даты измерений всех фото папки для Excel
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
          <span className="sm:hidden">{normalized ? 'МАСШТАБ ✓' : 'МАСШТАБ'}</span>
          <span className="hidden sm:inline">{normalized ? 'В МАСШТАБЕ' : 'МАСШТАБИРОВАНИЕ'}</span>
          {comparableCount > 0 && !normalized && (
            <span className="flex h-4 min-w-4 items-center justify-center bg-lab-blue/40 px-1 text-[10px] font-semibold text-white">
              {comparableCount}
            </span>
          )}
        </button>

        <AuthButton auth={auth} syncing={syncing} onLoginSuccess={onLoginSuccess} onLogout={onLogout} onSyncNow={onSyncNow} />
      </nav>
    </header>
  )
}
