import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Axis3d, Camera, Contrast, FolderOpen, FolderPlus, ImagePlus } from 'lucide-react'
import Workspace, { AreaRow, Scan, StageFrame, StageTitle, ToolRail } from '@/components/Workspace'
import { folderName } from '@/lib/folders'
import type { Photo } from '@/lib/types'
import { useMobile } from '@/lib/useMobile'
import { cn } from '@/lib/utils'

type Props = { onPick: () => void; onPickFolder?: () => void; onCapture?: () => void }

export function FolderEmptyState({ path, onPick, onPickFolder, onCapture }: Props & { path: string }) {
  return (
    <Workspace rail={<ToolRail disabled />}>
      <StageTitle name={folderName(path) || 'библиотека'} />
      <StageFrame>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-5 text-center">
          <FolderOpen className="size-10 shrink-0 text-lab-sky" aria-hidden="true" />
          <h2 className="max-w-full text-lg font-semibold text-white [overflow-wrap:anywhere]">{folderName(path) || 'Библиотека фото'}</h2>
          <p className="max-w-sm text-sm leading-relaxed text-lab-text/75">
            Здесь пока нет снимков. Откройте подпапку в списке справа или добавьте фото в текущую папку.
          </p>
          <div className={onCapture ? 'grid w-full max-w-[300px] grid-cols-2 gap-2' : 'flex flex-wrap items-center justify-center gap-2.5'}>
            {onCapture && (
              <button
                type="button"
                onClick={onCapture}
                className="col-span-2 flex min-h-11 shrink-0 touch-manipulation items-center justify-center gap-2 bg-lab-red px-5 font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_24px_rgba(224,30,60,.5)] outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white"
              >
                <Camera className="size-4" aria-hidden="true" />
                СДЕЛАТЬ ФОТО
              </button>
            )}
            <button
              type="button"
              onClick={onPick}
              className={
                onCapture
                  ? 'flex min-h-11 shrink-0 touch-manipulation items-center justify-center gap-1.5 border border-lab-sky/45 bg-lab-blue/10 px-3 font-mono text-xs font-medium tracking-[.08em] text-lab-text outline-none hover:border-lab-sky hover:bg-lab-blue/20 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue'
                  : 'flex min-h-11 shrink-0 items-center gap-2 bg-lab-red px-5 font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_24px_rgba(224,30,60,.5)] outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white'
              }
            >
              <ImagePlus className={cn('size-4', onCapture && 'text-lab-sky')} aria-hidden="true" />
              {onCapture ? 'ГАЛЕРЕЯ' : 'ДОБАВИТЬ ФОТО'}
            </button>
            {onPickFolder && (
              <button
                type="button"
                onClick={onPickFolder}
                className="flex min-h-11 shrink-0 items-center justify-center gap-1.5 border border-lab-sky/45 bg-lab-blue/10 px-3 font-mono text-xs font-medium tracking-[.08em] text-lab-text outline-none hover:border-lab-sky hover:bg-lab-blue/20 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue"
              >
                <FolderPlus className="size-4 text-lab-sky" aria-hidden="true" />
                ПАПКУ
              </button>
            )}
          </div>
        </div>
      </StageFrame>
      <AreaRow value="—" />
    </Workspace>
  )
}

function Key({ red, children }: { red?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'border px-[5px] font-mono text-[.82em] font-medium tracking-[.06em] whitespace-nowrap text-white',
        red ? 'border-lab-red/60 bg-lab-red/18' : 'border-lab-sky/50 bg-lab-blue/18',
      )}
    >
      {children}
    </span>
  )
}

const STEPS: { picture: Picture; title: string; text: ReactNode }[] = [
  {
    picture: 'shoot',
    title: 'Загрузите снимок с эталоном',
    text: (
      <>
        Квадрат 10×10 мм ищется автоматически — любой другой размер стороны задаётся в <Key>КВАДРАТ</Key>, а масштаб по линейке в <Key>ОТРЕЗОК</Key>.
      </>
    ),
  },
  {
    picture: 'outline',
    title: 'Выделите границу объекта',
    text: (
      <>
        Нажмите <Key red>АВТО</Key> и щёлкните внутри объекта — контур найдётся сам. Или обведите вручную через <Key red>ОБЛАСТЬ</Key>.
      </>
    ),
  },
  {
    picture: 'area',
    title: 'Оцените площадь и серию',
    text: (
      <>
        Внизу появится площадь в мм² и см². Через <Key>МАСШТАБИРОВАНИЕ</Key> сопоставьте серию в одном масштабе.
      </>
    ),
  },
]

const TIPS = [
  { Icon: Axis3d, title: 'Общая плоскость', text: 'эталон и измеряемый объект должны лежать в одной плоскости' },
  { Icon: Contrast, title: 'Чёткая граница', text: 'край объекта и метка масштаба должны быть хорошо различимы' },
]

// Экран приветствия: на телефоне кнопки загрузки сразу наверху (в первом экране), на компьютере — компактно без прокрутки
export default function EmptyState({ onPick, onPickFolder, onCapture }: Props) {
  const mobile = useMobile()
  const boxRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(1)
  useLayoutEffect(() => {
    const box = boxRef.current
    const content = contentRef.current
    if (!box || !content || mobile) return setFit(1)
    const check = () => setFit(Math.min(1, box.clientHeight / content.offsetHeight, box.clientWidth / content.offsetWidth))
    check()
    const ro = new ResizeObserver(check)
    ro.observe(box)
    ro.observe(content)
    return () => ro.disconnect()
  }, [mobile])

  const cta = (
    <div className="flex w-full flex-col items-center gap-2">
      <div className={onCapture ? 'grid w-full max-w-[300px] grid-cols-2 gap-2' : 'flex flex-wrap items-center justify-center gap-2.5'}>
        {onCapture && (
          <button
            type="button"
            onClick={onCapture}
            className="col-span-2 flex h-[44px] shrink-0 touch-manipulation items-center justify-center gap-2 bg-lab-red px-[22px] font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_24px_rgba(224,30,60,.5)] outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white"
          >
            <Camera className="size-4" aria-hidden="true" />
            СДЕЛАТЬ ФОТО
          </button>
        )}
        <button
          type="button"
          onClick={onPick}
          className={
            onCapture
              ? 'flex h-[42px] shrink-0 touch-manipulation items-center justify-center gap-1.5 border border-lab-sky/45 bg-lab-blue/10 px-3 font-mono text-xs font-medium tracking-[.08em] text-lab-text outline-none transition-colors hover:border-lab-sky hover:bg-lab-blue/20 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue'
              : 'flex h-[42px] shrink-0 items-center gap-2 bg-lab-red px-[22px] font-mono text-xs font-semibold tracking-[.1em] text-white shadow-[0_0_24px_rgba(224,30,60,.5)] outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white'
          }
        >
          <ImagePlus className={cn('size-4', onCapture && 'text-lab-sky')} aria-hidden="true" />
          {onCapture ? 'ГАЛЕРЕЯ' : 'ВЫБРАТЬ ФАЙЛЫ'}
        </button>
        {onPickFolder && (
          <button
            type="button"
            onClick={onPickFolder}
            className={cn(
              'flex h-[42px] shrink-0 items-center justify-center gap-1.5 border border-lab-sky/45 bg-lab-blue/10 font-mono text-xs font-medium tracking-[.08em] text-lab-text outline-none transition-colors hover:border-lab-sky hover:bg-lab-blue/20 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue',
              onCapture ? 'px-3' : 'gap-2 px-4',
            )}
          >
            <FolderPlus className="size-4 text-lab-sky" aria-hidden="true" />
            {onCapture ? 'ПАПКУ' : 'ВЫБРАТЬ ПАПКУ'}
          </button>
        )}
      </div>
      {!mobile && (
        <p className="text-[11.5px] text-lab-text/55">
          или перетащите фото / папку в окно · вставка из буфера <span className="text-lab-text/75">Ctrl+V</span>
        </p>
      )}
    </div>
  )

  return (
    <Workspace rail={<ToolRail disabled />}>
      <StageTitle name="новое фото" />
      <StageFrame>
        <div ref={boxRef} className="absolute inset-0 overflow-y-auto lg:flex lg:items-center lg:justify-center lg:overflow-hidden">
          <div
            ref={contentRef}
            className="flex min-h-full flex-col items-center justify-center gap-4 px-4 py-5 lg:min-h-0 lg:w-full lg:max-w-[870px] lg:shrink-0 lg:gap-[18px] lg:px-7 lg:py-5"
            style={fit < 1 ? { transform: `scale(${fit})` } : undefined}
          >
            <div className="text-center">
              <h2 className="text-xl font-semibold text-white lg:text-[24px]">Фотопланиметрия и сравнение в едином масштабе</h2>
              <p className="mt-1 text-xs text-lab-text/65 lg:text-[13px]">
                Измерение площади объектов по фото с масштабным эталоном
              </p>
            </div>

            {mobile && cta}

            <ol className="grid w-full max-w-[814px] gap-3.5 lg:grid-cols-3">
              {STEPS.map((step, n) => (
                <li key={step.title} className="flex flex-col gap-2.5 border border-[#3549A6] bg-[#0A0D22] p-3.5 shadow-[0_0_22px_rgba(53,73,166,.28)]">
                  <div className="flex items-center gap-2.5 lg:min-h-[42px]">
                    <span className="flex size-[26px] shrink-0 items-center justify-center bg-lab-blue text-[13px] font-semibold text-white">{n + 1}</span>
                    <span className="text-[13.5px] leading-snug font-semibold tracking-[.05em] text-white uppercase">{step.title}</span>
                  </div>
                  <div className="flex justify-center border border-lab-sky/20 bg-[#070918] py-1">
                    <StepPicture kind={step.picture} />
                  </div>
                  <p className="text-[13px] leading-[1.45] text-lab-text/85">{step.text}</p>
                </li>
              ))}
            </ol>

            <div className="w-full max-w-[814px] border border-lab-sky/30 bg-[#0A0D22]/70 px-3.5 py-2.5">
              <div className="mb-2 font-mono text-[10px] font-medium tracking-[.16em] text-lab-text/60 uppercase">Для большей точности рекомендуем</div>
              <div className="grid gap-3 sm:grid-cols-2">
                {TIPS.map(({ Icon, title, text }) => (
                  <div key={title} className="flex items-start gap-2.5">
                    <span className="flex size-[24px] shrink-0 items-center justify-center border border-lab-blue/80 bg-lab-blue/10 text-lab-sky" aria-hidden="true">
                      <Icon className="size-3.5" />
                    </span>
                    <span className="text-xs leading-[1.35]">
                      <span className="font-medium text-white">{title}</span>
                      <br />
                      <span className="text-lab-text/65">{text}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {!mobile && cta}
          </div>
        </div>
      </StageFrame>
      <AreaRow value="—" />
    </Workspace>
  )
}

type Picture = 'shoot' | 'outline' | 'area'

const BLOB = 'M78 36 C 98 26, 128 34, 132 54 C 136 74, 112 88, 94 84 C 74 80, 60 66, 64 52 C 66 44, 70 39, 78 36 Z'
const FRAME = [
  [17.5, 65.5],
  [34.5, 65.5],
  [34.5, 82.5],
  [17.5, 82.5],
]
const CLICKS = [
  [78, 36],
  [112, 32],
  [132, 54],
  [94, 84],
  [64, 52],
]

function StepPicture({ kind }: { kind: Picture }) {
  const id = useId()
  return (
    <svg viewBox="0 -2 160 100" className="block aspect-[200/112] w-full max-w-[200px]" aria-hidden="true">
      <rect x="8" y="22" width="144" height="74" fill="#F2EEE8" />
      {kind === 'shoot' && <path d={BLOB} fill="rgba(224,30,60,.45)" />}
      {kind === 'outline' && <path d={BLOB} fill="rgba(224,30,60,.18)" stroke="#E01E3C" strokeWidth="1.6" strokeDasharray="3 2" />}
      {kind === 'area' && (
        <>
          <defs>
            <clipPath id={`${id}c`}>
              <path d={BLOB} />
            </clipPath>
            <pattern id={`${id}p`} width="12" height="12" patternUnits="userSpaceOnUse" x="20" y="68">
              <path d="M12 0 H0 V12" fill="none" stroke="#E01E3C" strokeWidth=".7" />
            </pattern>
          </defs>
          <path d={BLOB} fill="rgba(224,30,60,.22)" />
          <rect x="8" y="22" width="144" height="74" fill={`url(#${id}p)`} clipPath={`url(#${id}c)`} />
          <path d={BLOB} fill="none" stroke="#E01E3C" strokeWidth="1.6" />
        </>
      )}
      <rect x="20" y="68" width="12" height="12" fill="#141414" />
      <text x="26" y="91" fontSize="6" textAnchor="middle" fill="#7a746c">
        1 см
      </text>
      {kind === 'shoot' && (
        <g fill="none" strokeWidth="1.4">
          <rect x="66" y="1" width="28" height="15" rx="2" fill="#0A0D22" stroke="#E8ECFA" />
          <rect x="71" y="-1" width="8" height="3" fill="#E8ECFA" stroke="none" />
          <circle cx="80" cy="8.5" r="4.2" stroke="#E8ECFA" />
          <path d="M80 17 V27 M76.5 23.5 L80 27.5 L83.5 23.5" stroke="#5170FF" strokeWidth="1.6" />
        </g>
      )}
      {kind !== 'shoot' && <rect x="17.5" y="65.5" width="17" height="17" fill="none" stroke="#5170FF" strokeWidth="1.6" />}
      {kind === 'outline' && (
        <>
          {FRAME.map(([x, y]) => (
            <circle key={`${x},${y}`} cx={x} cy={y} r="2.2" fill="#5170FF" />
          ))}
          {CLICKS.map(([x, y]) => (
            <circle key={`${x},${y}`} cx={x} cy={y} r="2.4" fill="#E01E3C" stroke="#fff" strokeWidth="1" />
          ))}
        </>
      )}
      {kind === 'area' && (
        <>
          <rect x="92" y="4" width="62" height="15" fill="#04050f" stroke="#E01E3C" strokeWidth="1" />
          <text x="123" y="14.6" fontSize="7.5" textAnchor="middle" fill="#fff">
            S = 2 152 мм²
          </text>
        </>
      )}
    </svg>
  )
}

export function LoadingState({ photo }: { photo: Photo }) {
  return (
    <Workspace rail={<ToolRail disabled />}>
      <StageTitle name={photo.name} />
      <StageFrame>
        <div className="absolute inset-x-6 inset-y-[30px] flex flex-col items-center justify-center gap-3">
          <div className="relative max-h-full max-w-full shadow-[0_20px_60px_rgba(0,0,0,.6)]">
            <img src={photo.url} alt={photo.name} className="block max-h-[calc(62svh-96px)] max-w-full object-contain lg:max-h-[calc(100svh-300px)]" />
            <Scan />
          </div>
          <div className="border border-lab-sky/35 bg-lab-bg/90 px-3 py-1.5 font-mono text-xs text-lab-text/85">
            Загрузка и поиск эталона…
          </div>
        </div>
      </StageFrame>
      <AreaRow value="—" />
    </Workspace>
  )
}
