// Парсинг, проверка и форматирование произвольного размера стороны квадратного эталона.
// По умолчанию используется 10 мм (1×1 см); допустимый диапазон синхронизирован с бэкендом.

export type SquareUnit = 'mm' | 'cm'

export const SQUARE_MIN_MM = 0.5
export const SQUARE_MAX_MM = 10000
export const SQUARE_PRESETS = [10, 20, 50] as const

const RU_NUM = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })

export function roundSquareMm(mm: number): number {
  return Math.round(mm * 100) / 100
}

export type ParseSquareResult = { ok: true; mm: number } | { ok: false; error: string }

export function parseSquareSizeInput(raw: string, unit: SquareUnit): ParseSquareResult {
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.')
  if (!cleaned) {
    return { ok: false, error: 'Укажите сторону квадрата' }
  }
  const value = Number(cleaned)
  if (!Number.isFinite(value)) {
    return { ok: false, error: 'Введите число (например, 15 или 2,5)' }
  }
  const rawMm = unit === 'cm' ? value * 10 : value
  if (rawMm < SQUARE_MIN_MM || rawMm > SQUARE_MAX_MM) {
    return {
      ok: false,
      error: unit === 'cm' ? 'Сторона квадрата — от 0,05 до 1 000 см' : 'Сторона квадрата — от 0,5 до 10 000 мм',
    }
  }
  return { ok: true, mm: roundSquareMm(rawMm) }
}

export function formatSquareInput(mm: number, unit: SquareUnit): string {
  const value = unit === 'cm' ? mm / 10 : mm
  const normalized = Number(value.toFixed(unit === 'cm' ? 3 : 2))
  return String(normalized).replace('.', ',')
}

export function formatSquareMm(mm: number): string {
  return `${RU_NUM.format(roundSquareMm(mm))} мм`
}
