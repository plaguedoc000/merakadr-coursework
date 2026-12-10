import type { Photo } from './types'

export function isComparablePhoto(photo: Photo): boolean {
  return photo.status === 'ready' && !!photo.marker && photo.width > 0 && photo.height > 0
    && photo.areas.some((area) => area.closed)
}

export function roundedAreaChange(before: number, after: number): number {
  const percent = (after - before) / before * 100
  const magnitude = Math.round(Math.abs(percent) * 10) / 10
  return magnitude ? Math.sign(percent) * magnitude : 0
}

export function areaTrend(areas: readonly number[]) {
  if (areas.length < 2 || areas.some((area) => !Number.isFinite(area) || area <= 0)) return null

  let reference = areas[0]
  let grew = false
  let shrank = false
  // Сохраняем опору при изменениях меньше точности вывода, чтобы видеть накопленный сдвиг.
  for (const area of areas.slice(1)) {
    const change = roundedAreaChange(reference, area)
    if (change === 0) continue
    grew ||= change > 0
    shrank ||= change < 0
    reference = area
  }
  if (grew && shrank) return 'mixed'
  if (grew) return 'increased'
  if (shrank) return 'decreased'
  return 'steady'
}
