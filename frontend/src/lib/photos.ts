// Фото хранятся на бэкенде: там ищется эталон и считаются площади. Здесь — состояние во вкладке

import type { ApiImage } from './api'
import { calibrationSig, areaSig } from './measure.ts'
import type { Area, Photo, Pt, Quad } from './types'

let nextId = 1
export const newId = (prefix: string) => `${prefix}${nextId++}`

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|heic|heif|tiff?)$/i

export const isImageFile = (file: File) => file.type.startsWith('image/') || IMAGE_EXT.test(file.name)

export function createPhoto(file: File, folderPath = ''): Photo {
  return {
    id: newId('p'),
    serverId: null,
    name: file.name,
    folderPath,
    url: URL.createObjectURL(file),
    width: 0,
    height: 0,
    status: 'loading',
    marker: null,
    segment: null,
    markerSource: null,
    server: null,
    areas: [],
  }
}

export const toQuad = (corners: [number, number][]) => corners.map(([x, y]) => ({ x, y })) as Quad

// Эталон и масштаб из ответа бэкенда
export function scaleFromServer(image: ApiImage): Pick<Photo, 'marker' | 'segment' | 'markerSizeMm' | 'markerSource' | 'server'> {
  const cal = image.calibration
  if (!cal) return { marker: null, segment: null, markerSizeMm: 10, markerSource: null, server: null }
  const marker = toQuad(cal.corners_px)
  const seg = cal.kind === 'segment' && cal.segment_px && cal.segment_mm ? cal.segment_px : null
  const segment = seg ? { a: { x: seg[0][0], y: seg[0][1] }, b: { x: seg[1][0], y: seg[1][1] }, mm: cal.segment_mm! } : null
  const markerSizeMm = segment ? 10 : (cal.marker_size_mm ?? 10)
  const sig = calibrationSig({ marker, segment, markerSizeMm })!
  const warnMap = new Map<string, { code: string; message: string }>()
  if (cal.method === 'auto') {
    for (const w of image.detection?.warnings ?? []) warnMap.set(w.code, w)
  }
  for (const w of cal.warnings ?? []) warnMap.set(w.code, w)
  return {
    marker,
    segment,
    markerSizeMm,
    markerSource: cal.method,
    server: { calibration: cal, sig, pxPerMm: cal.px_per_mm, uncertaintyPct: cal.uncertainty_pct, warnings: [...warnMap.values()] },
  }
}

export type AreaLink = { areaId: string; serverId: string; sig: string }

// Фото, уже лежащее на сервере (после перезагрузки страницы). links — какая область какому измерению на сервере соответствует
export function photoFromServer(image: ApiImage): { photo: Photo; links: AreaLink[] } {
  const scale = scaleFromServer(image)
  const links: AreaLink[] = []
  const calSig = scale.server?.sig ?? null
  const areas: Area[] = image.measurements
    .filter((m) => m.shape === 'polygon' && m.points)
    .map((m) => {
      const points = m.points!.map(([x, y]) => ({ x, y }))
      const holes = m.holes?.map((ring) => ring.map(([x, y]) => ({ x, y })))
      const id = newId('a')
      links.push({ areaId: id, serverId: m.id, sig: areaSig({ points, holes }) })
      return {
        id,
        points,
        holes,
        origin: m.origin,
        intensity: m.intensity,
        provenance: m.provenance,
        closed: true,
        server:
          calSig && m.area_mm2 != null
            ? {
                sig: `${calSig}|${areaSig({ points, holes })}`,
                metrics: m,
                areaMm2: m.area_mm2,
                perimeterMm: m.perimeter_mm ?? 0,
                uncertaintyPct: m.uncertainty_pct ?? 0,
                warnings: m.warnings,
              }
            : null,
      }
    })
  const photo: Photo = {
    id: newId('p'),
    serverId: image.id,
    name: image.filename,
    format: image.format,
    bitDepth: image.bit_depth,
    morePages: image.has_more_pages,
    capturedAt: image.captured_at ?? null,
    subject: image.subject ?? null,
    day: image.day ?? null,
    review: image.review,
    folderPath: image.folder_path ?? '',
    url: image.urls.file,
    width: image.width,
    height: image.height,
    status: 'ready',
    ...scale,
    areas,
  }
  return { photo, links }
}

// Своя группа на сервере у каждого браузера, чтобы на общем сайте не смешивать фото разных людей
let fallbackWorkspace = ''
export function workspaceId() {
  const make = () => `сессия-${Math.random().toString(36).slice(2, 10)}`
  try {
    let id = localStorage.getItem('onescale-workspace')
    if (!id) {
      id = make()
      localStorage.setItem('onescale-workspace', id)
    }
    return id
  } catch {
    fallbackWorkspace ||= make()
    return fallbackWorkspace
  }
}

// Активная библиотека: для вошедшего пользователя — личное пространство (синхронизируется между устройствами),
// для гостя — локальная сессия браузера
export const activeWorkspace = (user: { id: string } | null | undefined) => (user ? `user:${user.id}` : workspaceId())

// Загружает картинку. Событие load надёжнее img.decode(): decode может ждать, пока вкладка снова станет видимой
export function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Не удалось открыть фото'))
    img.src = url
  })
}

export const newArea = (point: Pt): Area => ({ id: newId('a'), points: [point], closed: false })

// Палитра «Лаборатории»: первая область — crimson, дальше sky blue, янтарь, бирюза, сирень, розовый
export const AREA_COLORS = ['#e01e3c', '#6495ed', '#f5a524', '#2dd4bf', '#a78bfa', '#f472b6']
// Эталон обводится синим, как --color-lab-blue в index.css
export const MARKER_COLOR = '#5170ff'

export const areaColor = (index: number) => AREA_COLORS[index % AREA_COLORS.length]
