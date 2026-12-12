export const units = { 'нм': 1e-6, 'мкм': 1e-3, 'мм': 1, 'см': 10, 'м': 1000 }

export function displayUnit(mm?: number): keyof typeof units {
  return mm && mm < .001 ? 'нм' : mm && mm < 1 ? 'мкм' : 'мм'
}

const cache = new Map<number, Intl.NumberFormat>()

// Число по-русски: запятая в дробях, пробел между разрядами
export function fmt(value: number, digits = 1) {
  if (value !== 0 && Math.abs(value) < 10 ** -digits) return value.toLocaleString("ru-RU", { maximumSignificantDigits: 4 })
  let f = cache.get(digits)
  if (!f) {
    f = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    cache.set(digits, f)
  }
  return f.format(value)
}

export function formatLengthMm(mm: number, digits = 1): string {
  if (!Number.isFinite(mm)) return '—'
  const abs = Math.abs(mm)
  const unit: keyof typeof units = abs > 0 && abs < 0.001 ? 'нм' : abs > 0 && abs < 1 ? 'мкм' : abs >= 1000 ? 'м' : 'мм'
  const val = mm / units[unit]
  const d = Math.abs(val - Math.round(val)) < 1e-4 ? 0 : digits
  return `${fmt(val, d)} ${unit}`
}

export function formatAreaMm2(mm2: number): { value: string; unit: string; secondary: string | null } {
  if (!Number.isFinite(mm2)) return { value: '—', unit: 'мм²', secondary: null }
  const abs = Math.abs(mm2)
  if (abs > 0 && abs < 1e-6) {
    return { value: fmt(mm2 / 1e-12, 1), unit: 'нм²', secondary: null }
  }
  if (abs > 0 && abs < 0.1) {
    return { value: fmt(mm2 / 1e-6, 1), unit: 'мкм²', secondary: null }
  }
  return {
    value: fmt(mm2, 1),
    unit: 'мм²',
    secondary: `${fmt(mm2 / 100, 2)} см²`,
  }
}

export function today() {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Метки 1, 2 или 5 × 10ⁿ всегда помещаются в доступную ширину.
export function pickScaleBar(pxPerMm: number, maxPx = 80) {
  if (!(pxPerMm > 0) || !Number.isFinite(pxPerMm)) return { mm: 0, label: '', px: 0 }
  const span = maxPx / pxPerMm
  const base = 10 ** Math.floor(Math.log10(span))
  const mm = (span >= 5 * base ? 5 : span >= 2 * base ? 2 : 1) * base
  const unit = mm >= 1000 ? 'м' : mm >= 10 ? 'см' : displayUnit(mm)
  return { mm, label: fmt(mm / units[unit], 0) + ' ' + unit, px: mm * pxPerMm }
}
