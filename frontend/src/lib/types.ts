import type { ApiCalibration, ApiMeasurement, Review } from './api'
export type Pt = { x: number; y: number }

// Углы эталона по часовой стрелке, начиная с левого верхнего
export type Quad = [Pt, Pt, Pt, Pt]

// Эталон-отрезок: два конца и его длина в мм (например, по шкале линейки на фото)
export type Segment = { a: Pt; b: Pt; mm: number }

export type Warning = { code: string; message: string }

// Что посчитал бэкенд. sig — для каких углов эталона (и точек области) посчитано:
// если с тех пор что-то подвинули, число устарело и до ответа сервера показываем расчёт в браузере
export type ServerScale = { calibration?: ApiCalibration; sig: string; pxPerMm: number; uncertaintyPct: number; warnings: Warning[] }
export type ServerArea = { metrics?: ApiMeasurement; sig: string; areaMm2: number; perimeterMm: number; uncertaintyPct: number; warnings: Warning[] }

export type Provenance = {
  algorithm?: string
  algorithm_version?: string
  confidence?: number
  spread_pct?: number
  initial_points?: Pt[]
}

export type Area = {
  holes?: Pt[][]
  origin?: ApiMeasurement['origin']
  intensity?: ApiMeasurement['intensity']
  provenance?: Provenance
  id: string
  points: Pt[]
  closed: boolean
  server?: ServerArea | null
}

export type Photo = {
  id: string
  format?: string
  bitDepth?: number
  morePages?: boolean
  capturedAt?: string | null
  subject?: string | null
  day?: number | null
  review?: Review | null
  serverId: string | null // id фото на бэкенде, пока фото загружается — null
  name: string
  folderPath: string // пустая строка — корень библиотеки
  url: string
  width: number
  height: number
  status: 'loading' | 'ready'
  // Квадрат эталона. Если эталон — отрезок, здесь «виртуальный» квадрат 1×1 см в его масштабе (segmentQuad):
  // по нему считаются площади, а на фото рисуется сам отрезок
  marker: Quad | null
  segment: Segment | null
  // Сторона квадратного эталона в мм (по умолчанию 10 мм; для отрезка длина хранится в segment.mm)
  markerSizeMm?: number
  markerSource: 'auto' | 'manual' | null
  server: ServerScale | null
  areas: Area[]
}

// marker — эталон, area — многоугольник по точкам, auto — область «волшебной палочкой», ruler — линейка
export type Tool = 'marker' | 'segment' | 'area' | 'auto' | 'ruler'
