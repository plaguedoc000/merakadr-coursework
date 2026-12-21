import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Photo } from '@/lib/types'
import { areaOf } from '@/lib/measure'
import { fmt, units, displayUnit } from '@/lib/format'
import { cn } from '@/lib/utils'

const UNIT_LIST: (keyof typeof units)[] = ['нм', 'мкм', 'мм', 'см']

const ORIGIN_LABELS = {
  manual: 'Вручную',
  click: 'Автовыделение',
  corrected: 'С правками',
  series: 'Из серии',
} as const

export function Morphometry({ photo, onMetaSaved }: { photo: Photo; onMetaSaved?: (patch: { subject?: string | null; day?: number | null }) => void }) {
  const [unit, setUnit] = useState<keyof typeof units>(displayUnit(photo.segment?.mm))
  const [copied, setCopied] = useState(false)
  const [subjectDraft, setSubjectDraft] = useState(photo.subject ?? '')
  const [dayDraft, setDayDraft] = useState(photo.day != null ? String(photo.day) : '')
  const [savingMeta, setSavingMeta] = useState(false)
  const k = units[unit]
  const length = (v?: number | null) => (v == null ? '—' : `${fmt(v / k, 2)} ${unit}`)
  const area = (v?: number | null) => (v == null ? '—' : `${fmt(v / k ** 2, 2)} ${unit}²`)
  const num = (v?: number | null, digits = 3) => (v == null ? '—' : fmt(v, digits))

  async function saveMeta() {
    if (!photo.serverId || savingMeta) return
    setSavingMeta(true)
    try {
      const parsedDay = dayDraft.trim() === '' ? null : Number(dayDraft.replace(',', '.'))
      if (parsedDay !== null && (!Number.isFinite(parsedDay) || parsedDay < 0 || parsedDay > 3650)) {
        toast.error('Сутки должны быть числом от 0 до 3650')
        return
      }
      const img = await api.patchImage(photo.serverId, {
        subject: subjectDraft.trim(),
        day: parsedDay ?? undefined,
        clear_day: parsedDay === null,
      })
      onMetaSaved?.({ subject: img.subject ?? null, day: img.day ?? null })
      toast.success('Данные серии сохранены')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось сохранить метаданные')
    } finally {
      setSavingMeta(false)
    }
  }

  function copyTable() {
    const lines: string[] = []
    photo.areas.forEach((a, i) => {
      const cur = areaOf(photo, a)
      const m = cur?.fromServer ? a.server?.metrics : null
      lines.push(`Область ${i + 1}\t${ORIGIN_LABELS[a.origin ?? 'manual']}`)
      if (cur && m) {
        lines.push(`Чистая площадь (${unit}²)\t${fmt(cur.mm2 / k ** 2, 3)}`)
        if (m.gross_area_mm2 != null) lines.push(`Полная площадь (${unit}²)\t${fmt(m.gross_area_mm2 / k ** 2, 3)}`)
        if (m.holes_count) {
          lines.push(`Отверстия (${unit}²)\t${fmt((m.holes_area_mm2 ?? 0) / k ** 2, 3)}`)
          lines.push(`Доля отверстий (%)\t${fmt(m.holes_pct ?? 0, 2)}`)
        }
        lines.push(`Периметр (${unit})\t${fmt(cur.perimeterMm / k, 3)}`)
        if (m.feret_max_mm != null) lines.push(`Макс. Ферет (${unit})\t${fmt(m.feret_max_mm / k, 3)}`)
        if (m.feret_min_mm != null) lines.push(`Мин. Ферет (${unit})\t${fmt(m.feret_min_mm / k, 3)}`)
        if (m.bbox_width_mm != null && m.bbox_height_mm != null) {
          lines.push(`Габариты X × Y (${unit})\t${fmt(m.bbox_width_mm / k, 3)} × ${fmt(m.bbox_height_mm / k, 3)}`)
        }
        if (m.ellipse_major_mm != null && m.ellipse_minor_mm != null) {
          lines.push(`Оси эллипса (${unit})\t${fmt(m.ellipse_major_mm / k, 3)} × ${fmt(m.ellipse_minor_mm / k, 3)}`)
        }
        if (m.aspect_ratio != null) lines.push(`Отношение осей (AR)\t${fmt(m.aspect_ratio, 3)}`)
        if (m.circularity != null) lines.push(`Циркулярность\t${fmt(m.circularity, 3)}`)
        if (m.roundness != null) lines.push(`Округлость\t${fmt(m.roundness, 3)}`)
        if (m.solidity != null) lines.push(`Солидность\t${fmt(m.solidity, 3)}`)
      }
      a.intensity?.forEach((ch) => {
        lines.push(
          `Канал ${ch.channel}\tmin=${ch.min}\tmax=${ch.max}\tmean=${fmt(ch.mean, 2)}\tstd=${fmt(ch.std, 2)}\tRawIntDen=${ch.raw_int_den}`,
        )
      })
    })
    if (!lines.length) return
    navigator.clipboard
      ?.writeText(lines.join('\n'))
      .then(() => {
        setCopied(true)
        toast.success('Метрики скопированы для вставки в таблицу')
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => toast.error('Не удалось скопировать'))
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Метаданные кадра и переключатель единиц */}
      <div className="flex flex-wrap items-center justify-between gap-2 border border-lab-sky/25 bg-[#070918] px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-lab-text/80 tabular-nums">
          <span className="font-semibold text-white">{photo.format ?? 'IMAGE'}</span>
          {photo.bitDepth && (
            <span className="border border-lab-sky/35 bg-lab-blue/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[#B8CCFF]">
              {photo.bitDepth} бит
            </span>
          )}
          <span>
            {photo.width} × {photo.height} px
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex border border-lab-sky/35" role="group" aria-label="Единицы измерения">
            {UNIT_LIST.map((u) => (
              <button
                key={u}
                type="button"
                aria-pressed={unit === u}
                onClick={() => setUnit(u)}
                className={cn(
                  'h-7 px-2 text-[11px] font-semibold transition-colors',
                  unit === u ? 'bg-lab-blue text-white' : 'text-lab-text/75 hover:bg-lab-blue/15 hover:text-white',
                )}
              >
                {u}
              </button>
            ))}
          </div>

          {photo.areas.length > 0 && (
            <button
              type="button"
              onClick={copyTable}
              className="flex h-7 items-center gap-1.5 border border-lab-sky/40 bg-[#0A0D22] px-2.5 text-[11px] font-medium text-lab-text hover:border-lab-blue hover:text-white"
            >
              {copied ? <Check className="size-3.5 text-emerald-400" aria-hidden="true" /> : <Copy className="size-3.5 text-lab-sky" aria-hidden="true" />}
              <span>{copied ? 'Скопировано' : 'Копировать'}</span>
            </button>
          )}
        </div>
      </div>

      {photo.morePages && (
        <div className="border border-lab-warn/50 bg-lab-warn/10 px-3 py-2 text-xs text-lab-warn">
          Многостраничный TIFF — открыта первая страница.
        </div>
      )}

      {photo.serverId && (
        <div className="flex flex-wrap items-end gap-2 border border-lab-sky/20 bg-[#070918]/75 px-3 py-2.5 text-xs">
          <label className="flex min-w-36 flex-1 flex-col gap-1 text-[10.5px] text-lab-text/65">
            <span>Животное / серия</span>
            <input
              value={subjectDraft}
              onChange={(e) => setSubjectDraft(e.target.value)}
              placeholder={photo.folderPath || 'напр. Самец №1 (К)'}
              className="h-7 border border-lab-sky/35 bg-[#0A0D22] px-2 text-xs text-white outline-none focus:border-lab-blue"
            />
          </label>
          <label className="flex w-24 flex-col gap-1 text-[10.5px] text-lab-text/65">
            <span>Сутки</span>
            <input
              value={dayDraft}
              onChange={(e) => setDayDraft(e.target.value)}
              inputMode="decimal"
              placeholder="0, 7, 14..."
              className="h-7 border border-lab-sky/35 bg-[#0A0D22] px-2 text-xs text-white outline-none tabular-nums focus:border-lab-blue"
            />
          </label>
          <button
            type="button"
            disabled={savingMeta}
            onClick={() => void saveMeta()}
            className="h-7 border border-lab-blue bg-lab-blue/25 px-3 text-[11px] font-semibold text-white hover:bg-lab-blue/40 disabled:opacity-45"
          >
            Сохранить
          </button>
          {photo.capturedAt && (
            <span className="w-full text-[10.5px] text-lab-text/55 tabular-nums">
              EXIF дата съёмки: {photo.capturedAt.replace('T', ' ')}
            </span>
          )}
        </div>
      )}

      {!photo.marker && (
        <div className="border border-lab-warn/50 bg-lab-warn/10 px-3 py-2 text-xs text-lab-warn">
          Масштаб не задан. Физические размеры появятся сразу после указания эталона; исходный сигнал TIFF доступен уже сейчас.
        </div>
      )}

      {!photo.areas.length && (
        <div className="border border-dashed border-lab-sky/30 bg-[#070918]/70 px-4 py-6 text-center text-xs text-lab-text/75">
          Область ещё не выделена. Выберите «Авто» (W) или «Область» (A) в редакторе, чтобы рассчитать морфометрию.
        </div>
      )}

      {photo.areas.map((a, i) => {
        const current = areaOf(photo, a)
        const m = current?.fromServer ? a.server?.metrics : null
        const hasHoles = (m?.holes_count ?? 0) > 0
        return (
          <section key={a.id} className="flex flex-col gap-3 border border-lab-sky/25 bg-[#070918]/80 p-3.5">
            <div className="flex items-center justify-between gap-2 border-b border-lab-sky/20 pb-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">Область {i + 1}</span>
                <span className="border border-lab-sky/30 bg-lab-blue/12 px-1.5 py-0.5 text-[10.5px] font-medium text-[#B8CCFF]">
                  {ORIGIN_LABELS[a.origin ?? 'manual']}
                </span>
              </div>
              {current && (
                <span className="text-sm font-semibold text-white tabular-nums">
                  S = {area(current.mm2)}
                </span>
              )}
            </div>

            {current &&
              (m ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <MetricGroup
                    title="Площадь и граница"
                    rows={[
                      ['Чистая площадь', area(current.mm2)],
                      ...(hasHoles
                        ? ([
                            ['Полная площадь', area(m.gross_area_mm2)],
                            ['Отверстия', `${area(m.holes_area_mm2)} (${num(m.holes_pct, 1)}%, ${m.holes_count} шт.)`],
                          ] as [string, string][])
                        : []),
                      ['Периметр', length(current.perimeterMm)],
                    ]}
                  />

                  <MetricGroup
                    title="Линейные размеры"
                    rows={[
                      ['Макс. диаметр Ферета', length(m.feret_max_mm)],
                      ['Мин. диаметр Ферета', length(m.feret_min_mm)],
                      ['Угол Ферета', `${num(m.feret_angle_deg, 1)}°`],
                      ['Габариты (X × Y)', `${length(m.bbox_width_mm)} × ${length(m.bbox_height_mm)}`],
                    ]}
                  />

                  <MetricGroup
                    title="Аппроксимирующий эллипс"
                    rows={[
                      ['Большая ось', length(m.ellipse_major_mm)],
                      ['Малая ось', length(m.ellipse_minor_mm)],
                      ['Угол эллипса', `${num(m.ellipse_angle_deg, 1)}°`],
                      ['Отношение осей (AR)', num(m.aspect_ratio, 3)],
                    ]}
                  />

                  <MetricGroup
                    title="Индексы формы"
                    rows={[
                      ['Циркулярность', num(m.circularity, 3)],
                      ['Округлость', num(m.roundness, 3)],
                      ['Солидность', num(m.solidity, 3)],
                    ]}
                  />

                  {(m.provenance?.algorithm || m.initial_area_mm2 != null || m.operator_delta_pct != null) && (
                    <div className="sm:col-span-2">
                      <MetricGroup
                        title="Валидация контура (авто vs оператор)"
                        rows={[
                          ...(m.provenance?.algorithm ? ([['Алгоритм', m.provenance.algorithm]] as [string, string][]) : []),
                          ...(m.provenance?.confidence != null ? ([['Уверенность алгоритма', `${fmt(m.provenance.confidence * 100, 0)}%`]] as [string, string][]) : []),
                          ...(m.initial_area_mm2 != null ? ([['Исходная авто-площадь', area(m.initial_area_mm2)]] as [string, string][]) : []),
                          ...(m.operator_delta_pct != null
                            ? ([['Правка оператора', `${m.operator_delta_pct > 0 ? '+' : ''}${fmt(m.operator_delta_pct, 2)}%`]] as [string, string][])
                            : []),
                          ...(m.operator_dice != null ? ([['Совпадение Dice', num(m.operator_dice, 3)]] as [string, string][]) : []),
                        ]}
                      />
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-lab-text/65">Расчёт точных параметров на сервере…</p>
              ))}

            {a.intensity && a.intensity.length > 0 && (
              <div className="mt-1">
                <h4 className="mb-1.5 text-[11px] font-semibold tracking-[.08em] text-lab-sky uppercase">
                  Интенсивность сигнала (исходный TIFF)
                </h4>
                <div className="overflow-x-auto border border-lab-sky/20">
                  <table className="w-full text-left text-[11.5px] tabular-nums">
                    <thead className="border-b border-lab-sky/20 bg-[#0A0D22] text-[10.5px] text-lab-text/70">
                      <tr>
                        <th className="px-2.5 py-1.5 font-medium">Канал</th>
                        <th className="px-2.5 py-1.5 font-medium">Мин – Макс</th>
                        <th className="px-2.5 py-1.5 font-medium">Среднее ± σ</th>
                        <th className="px-2.5 py-1.5 font-medium">Медиана</th>
                        <th className="px-2.5 py-1.5 font-medium">RawIntDen</th>
                        {m && <th className="px-2.5 py-1.5 font-medium">IntDen ({unit}²)</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-lab-sky/12 text-white">
                      {a.intensity.map((ch) => (
                        <tr key={ch.channel}>
                          <td className="px-2.5 py-1.5 font-semibold text-[#B8CCFF]">Канал {ch.channel}</td>
                          <td className="px-2.5 py-1.5">
                            {ch.min} – {ch.max}
                          </td>
                          <td className="px-2.5 py-1.5">
                            {fmt(ch.mean, 2)} ± {fmt(ch.std, 2)}
                          </td>
                          <td className="px-2.5 py-1.5">{fmt(ch.median, 1)}</td>
                          <td className="px-2.5 py-1.5">{ch.raw_int_den.toLocaleString('ru-RU')}</td>
                          {m && (
                            <td className="px-2.5 py-1.5">
                              {ch.int_den != null ? fmt(ch.int_den / k ** 2, 2) : '—'}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

function MetricGroup({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="border border-lab-sky/18 bg-[#0A0D22]/85 p-2.5">
      <h4 className="mb-1.5 text-[10.5px] font-semibold tracking-[.08em] text-lab-sky uppercase">{title}</h4>
      <dl className="flex flex-col divide-y divide-lab-sky/12 text-xs tabular-nums">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-2 py-1">
            <dt className="text-lab-text/75">{label}</dt>
            <dd className="text-right font-medium text-white">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
