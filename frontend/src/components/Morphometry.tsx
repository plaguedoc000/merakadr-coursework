import { useState } from 'react'
import type { Photo } from '@/lib/types'
import { areaOf } from '@/lib/measure'
import { fmt, units, displayUnit } from '@/lib/format'

export function Morphometry({ photo }: { photo: Photo }) {
  const [unit, setUnit] = useState<keyof typeof units>(displayUnit(photo.segment?.mm))
  const k = units[unit]
  const length = (v?: number) => (v == null ? '—' : fmt(v / k, 3) + ' ' + unit)
  const area = (v?: number) => (v == null ? '—' : fmt(v / k ** 2, 3) + ' ' + unit + '²')
  const number = (v?: number) => (v == null ? '—' : fmt(v, 3))
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="truncate">
          {photo.format} · {photo.bitDepth} бит · {photo.width} × {photo.height}
        </span>
        <select
          aria-label="Единицы измерения"
          value={unit}
          onChange={(e) => setUnit(e.target.value as keyof typeof units)}
        >
          {Object.keys(units).map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </div>
      {photo.morePages && <p className="text-lab-warn">Открыта только первая страница TIFF.</p>}
      {!photo.marker && <p className="text-lab-warn">Задайте масштаб, чтобы рассчитать длины и площади.</p>}
      {!photo.areas.length && <p>Выберите «Авто» и нажмите на объект или обведите его инструментом «Область».</p>}
      {photo.areas.map((a, i) => {
        const current = areaOf(photo, a)
        const m = current?.fromServer ? a.server?.metrics : null
        const rows = [
          ['Чистая площадь', area(current?.mm2)],
          ['Полная площадь', area(m?.gross_area_mm2)],
          ['Отверстия', area(m?.holes_area_mm2)],
          ['Доля отверстий', number(m?.holes_pct) + ' %'],
          ['Периметр с отверстиями', length(current?.perimeterMm)],
          ['Число отверстий', m?.holes_count],
          ['Макс. Ферет', length(m?.feret_max_mm)],
          ['Мин. Ферет', length(m?.feret_min_mm)],
          ['Угол Ферета', number(m?.feret_angle_deg) + '°'],
          ['Угол эллипса', number(m?.ellipse_angle_deg) + '°'],
          ['Габарит по X', length(m?.bbox_width_mm)],
          ['Габарит по Y', length(m?.bbox_height_mm)],
          ['Большая ось', length(m?.ellipse_major_mm)],
          ['Малая ось', length(m?.ellipse_minor_mm)],
          ['Отношение осей', number(m?.aspect_ratio)],
          ['Округлость', number(m?.roundness)],
          ['Циркулярность', number(m?.circularity)],
          ['Солидность', number(m?.solidity)],
        ]
        return (
          <section key={a.id}>
            <h3>
              Область {i + 1} ·{' '}
              {
                { manual: 'вручную', click: 'по клику', corrected: 'с правками', series: 'по примерам' }[
                  a.origin ?? 'manual'
                ]
              }
            </h3>
            {current &&
              (m ? (
                <dl className="grid gap-x-6 tabular-nums sm:grid-cols-2">
                  {rows.map(([name, value]) => (
                    <div
                      key={name}
                      className="flex items-baseline justify-between gap-2 border-b border-lab-sky/15 py-1.5"
                    >
                      <dt className="text-lab-text/75">{name}</dt>
                      <dd className="font-medium text-white">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p>Ожидание расчёта по сохранённому контуру…</p>
              ))}
            {a.intensity?.map((ch) => (
              <p key={ch.channel} className="mt-3 tabular-nums">
                Канал {ch.channel} · {ch.min}–{ch.max} · среднее {fmt(ch.mean, 2)} · σ {fmt(ch.std, 2)} · медиана{' '}
                {fmt(ch.median)} · RawIntDen {ch.raw_int_den}
                {m && ch.int_den != null && (
                  <>
                    {' '}
                    · IntDen {fmt(ch.int_den / k ** 2, 3)} ед.·{unit}²
                  </>
                )}
              </p>
            ))}
          </section>
        )
      })}
    </>
  )
}
