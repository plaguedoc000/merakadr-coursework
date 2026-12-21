import type { Area, Pt } from './types'

export type Reference = 'square' | 'grid' | 'frame' | 'scale_bar' | 'ruler'
export type Optics = { name: string; width: number; height: number; px_per_mm: number }
export type Review = { status: 'approved' | 'rejected' | 'pending'; score?: number; reason?: string }
export type Batch = {
  id: string; done: number; total: number; state: 'running' | 'queued' | 'stopping' | 'finished' | 'failed' | 'cancelled'
  errors: Record<string, string>; updated: string[]
}
export type Region = { points: [number, number][]; holes: [number, number][][] }
export type RefineMode = 'new' | 'add' | 'subtract'
export type RefineStrategy = 'auto' | 'color' | 'boundary'
export type Intensity = { channel: string; min: number; max: number; mean: number; median: number; std: number; raw_int_den: number; int_den?: number }

// Все запросы к бэкенду идут через этот файл. Типы повторяют ответы backend/app/main.py
// Все координаты — в пикселях фото с бэкенда (urls.file), а не экрана

export type ApiWarning = { code: string; message: string }

export type Health = {
  status: string
  version: string
  images: number
  heic_supported: boolean
  offline?: boolean
  max_upload_mb?: number
}

export type ApiCalibration = {
  reference?: Reference | 'preset'
  label?: string
  pitch_mm?: number
  steps?: number
  paper?: string
  kind?: 'square' | 'segment'
  corners_px: [number, number][]
  marker_size_mm?: number
  // эталон-отрезок: два конца и длина в мм
  segment_px?: [number, number][]
  segment_mm?: number
  method: 'auto' | 'manual'
  px_per_mm: number
  uncertainty_pct: number
  perspective_used: boolean
  warnings: ApiWarning[]
}

export type ApiMeasurement = {
  id: string
  label: string | null
  shape: 'polygon' | 'circle' | 'ellipse'
  points?: [number, number][]
  holes?: [number, number][][]
  intensity?: Intensity[]
  origin?: 'click' | 'series' | 'manual' | 'corrected'
  provenance?: { algorithm?: string; algorithm_version?: string; confidence?: number; spread_pct?: number }
  initial_area_mm2?: number | null
  operator_delta_pct?: number | null
  operator_dice?: number | null
  gross_area_mm2?: number
  holes_area_mm2?: number
  holes_pct?: number
  holes_count?: number
  feret_max_mm?: number
  feret_min_mm?: number
  feret_angle_deg?: number
  bbox_width_mm?: number
  bbox_height_mm?: number
  ellipse_major_mm?: number
  ellipse_minor_mm?: number
  ellipse_angle_deg?: number
  aspect_ratio?: number
  circularity?: number
  roundness?: number
  solidity?: number
  area_mm2: number | null
  perimeter_mm: number | null
  uncertainty_pct: number | null
  warnings: ApiWarning[]
}

export type ApiImage = {
  id: string
  filename: string
  bit_depth: number
  format: string
  has_more_pages: boolean
  captured_at?: string | null
  subject?: string | null
  day?: number | null
  review?: Review
  folder_path: string
  width: number
  height: number
  status: 'uploaded' | 'marker_not_found' | 'marker_found' | 'calibrated'
  urls: { file: string; preview: string; original: string }
  detection: { found: boolean; warnings?: ApiWarning[] } | null
  calibration: ApiCalibration | null
  measurements: ApiMeasurement[]
}

export type SeriesEntry = {
  image_id: string
  filename: string
  subject: string
  day: number | null
  day_source: string
  captured_at: string | null
  calibration_source: string
  calibration_label: string
  px_per_mm: number | null
  area_mm2: number | null
  perimeter_mm: number | null
  pct_of_baseline: number | null
  change_from_baseline_pct: number | null
  change_from_prev_pct: number | null
  initial_area_mm2: number | null
  operator_delta_pct: number | null
  operator_dice: number | null
  confidence: number | null
  algorithm: string
  origin: string
  review_status: string
  warnings: string[]
}

export type SeriesReport = {
  generated_at: string
  series: { subject: string; count: number; baseline_mm2: number | null; scale_ratio: number; items: SeriesEntry[] }[]
  calibration_alerts: { subject: string; code: string; message: string }[]
  validation: {
    total_images: number
    calibrated_images: number
    per_frame_calibrated: number
    preset_calibrated: number
    per_frame_pct: number
    measured_images: number
    approved_images: number
    rejected_images: number
    auto_measured_images: number
    accepted_unchanged: number
    accepted_unchanged_pct: number | null
    median_operator_delta_pct: number | null
    p90_operator_delta_pct: number | null
    median_operator_dice: number | null
  }
}

export type OperatorComparison = {
  n_matched: number
  only_in_a: string[]
  only_in_b: string[]
  median_abs_diff_pct: number
  p90_abs_diff_pct: number
  mean_bias_mm2: number
  loa_low_mm2: number
  loa_high_mm2: number
  mean_bias_pct: number
  icc_2_1: number | null
  median_dice: number | null
  rows: {
    filename: string
    area_a_mm2: number
    area_b_mm2: number
    diff_mm2: number
    diff_pct: number
    abs_diff_pct: number
    dice: number | null
  }[]
}

type Upload = { images: ApiImage[]; errors: { filename: string; message: string }[] }

export type AuthUser = { id: string; name: string; email?: string }

export type AuthState = { user: AuthUser | null; flida_client_id: string | null }

export type LoginResult = { user: AuthUser; claimed_images?: number }

async function send(path: string, init?: RequestInit): Promise<Response> {
  const json = typeof init?.body === 'string'
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: json ? { 'Content-Type': 'application/json', ...init?.headers } : init?.headers,
    })
  } catch {
    throw new Error('Сервер недоступен. Проверьте интернет или что бэкенд запущен')
  }
  if (!res.ok) {
    let message = `Ошибка сервера: ${res.status}`
    try {
      const body = await res.json()
      const detail = body?.detail
      if (typeof detail === 'string') message = detail
      else if (detail?.message) message = detail.message
    } catch {
      // ответ не JSON — оставляем код ошибки
    }
    throw new Error(message)
  }
  return res
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  return (await send(path, init)).json() as Promise<T>
}

const pairs = (pts: { x: number; y: number }[]) => pts.map((p) => [p.x, p.y])
const ids = (list: string[]) => `image_ids=${list.map(encodeURIComponent).join(',')}`

export const api = {
  health: () => request<Health>('/health'),

  // Авторизация: встроенные аккаунты МераКадр и опциональный Флида ID. Сессия хранится в HttpOnly cookie
  me: () => request<AuthState>('/auth/me'),

  register: (login: string, password: string, name?: string, guestGroup?: string) =>
    request<LoginResult>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ login, password, name: name?.trim() || undefined, guest_group: guestGroup }),
    }),

  login: (login: string, password: string, guestGroup?: string) =>
    request<LoginResult>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login, password, guest_group: guestGroup }),
    }),

  loginFlida: (accessToken: string, guestGroup?: string) =>
    request<LoginResult>('/auth/flida', {
      method: 'POST',
      body: JSON.stringify({ access_token: accessToken, guest_group: guestGroup }),
    }),

  logout: () => request<{ user: null }>('/auth/logout', { method: 'POST' }),

  // Фото одного браузера лежат на сервере в своей группе, см. workspaceId() в photos.ts
  listImages: (group: string) => request<{ images: ApiImage[] }>(`/images?group=${encodeURIComponent(group)}`),
  listFolders: (group: string) => request<{ folders: string[] }>(`/folders?group=${encodeURIComponent(group)}`),
  addFolders: (group: string, paths: string[]) =>
    request<{ folders: string[] }>('/folders', { method: 'POST', body: JSON.stringify({ group, paths }) }),
  deleteFolder: (group: string, path: string) =>
    request<{ deleted_images: string[] }>(`/folders?${new URLSearchParams({ group, path })}`, { method: 'DELETE' }),

  // Сервер ищет эталон и калибрует каждый снимок при загрузке.
  uploadImage: (file: File, group: string, folderPath = '') => {
    const form = new FormData()
    form.append('files', file, file.name)
    form.append('reference', 'smart')
    form.append('group', group)
    form.append('folder_path', folderPath)
    return request<Upload>('/images', { method: 'POST', body: form })
  },

  deleteImage: (id: string) => send(`/images/${id}`, { method: 'DELETE' }),

  patchImage: (id: string, patch: { subject?: string; day?: number | null; clear_day?: boolean; note?: string; filename?: string }) =>
    request<ApiImage>(`/images/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  detectMarker: (id: string, markerSizeMm?: number) =>
    request<ApiImage>(`/images/${id}/detect`, {
      method: 'POST',
      body: JSON.stringify(markerSizeMm ? { marker_size_mm: markerSizeMm } : {}),
    }),

  clearCalibration: (id: string) => request<ApiImage>(`/images/${id}/calibration`, { method: 'DELETE' }),

  setCorners: (id: string, corners: { x: number; y: number }[], markerSizeMm?: number) =>
    request<ApiImage>(`/images/${id}/calibration`, {
      method: 'PUT',
      body: JSON.stringify({ corners: pairs(corners), ...(markerSizeMm ? { marker_size_mm: markerSizeMm } : {}) }),
    }),

  // Смена только стороны квадратного эталона без перезаписи углов (сохраняет method=auto и субпиксельную точность)
  setMarkerSize: (id: string, markerSizeMm: number) =>
    request<ApiImage>(`/images/${id}/calibration`, {
      method: 'PUT',
      body: JSON.stringify({ marker_size_mm: markerSizeMm }),
    }),

  // Эталон-отрезок: два конца и сколько это мм
  setSegment: (id: string, seg: { a: { x: number; y: number }; b: { x: number; y: number }; mm: number }) =>
    request<ApiImage>(`/images/${id}/calibration`, {
      method: 'PUT',
      body: JSON.stringify({ segment: pairs([seg.a, seg.b]), segment_mm: seg.mm }),
    }),

  validateArea: (id: string, points: Pt[], holes: Pt[][]) =>
    request<ApiMeasurement>(`/images/${id}/measurements`, {
      method: 'POST', body: JSON.stringify({ points: pairs(points), holes: holes.map(pairs), save: false }),
    }),
  addArea: (id: string, area: Area, label: string) =>
    request<ApiMeasurement>(`/images/${id}/measurements`, {
      method: 'POST',
      body: JSON.stringify({
        shape: 'polygon',
        points: pairs(area.points),
        holes: area.holes?.map(pairs),
        origin: area.origin === 'series' ? 'corrected' : area.origin,
        provenance: area.provenance
          ? {
              algorithm: area.provenance.algorithm,
              algorithm_version: area.provenance.algorithm_version,
              confidence: area.provenance.confidence,
              spread_pct: area.provenance.spread_pct,
              initial_points: area.provenance.initial_points ? pairs(area.provenance.initial_points) : undefined,
            }
          : undefined,
        label,
      }),
    }),

  updateArea: (id: string, mid: string, area: Area) =>
    request<ApiMeasurement>(`/images/${id}/measurements/${mid}`, {
      method: 'PATCH',
      body: JSON.stringify({ shape: 'polygon', points: pairs(area.points), holes: (area.holes ?? []).map(pairs) }),
    }),

  deleteArea: (id: string, mid: string) => send(`/images/${id}/measurements/${mid}`, { method: 'DELETE' }),

  // «Волшебная палочка»: щелчок внутри объекта — сервер находит его контур.
  // union — уже выделенные области: новая заливка объединится с ними (контуров может стать несколько)
  autocontour: (id: string, point: { x: number; y: number }, union?: { x: number; y: number }[][]) =>
    request<{ points_px: [number, number][]; contours_px: [number, number][][]; warnings: ApiWarning[] }>(`/images/${id}/autocontour`, {
      method: 'POST',
      body: JSON.stringify({ point: [point.x, point.y], union: union?.map(pairs) }),
    }),

  reference: (id: string, reference: Reference, pitch_mm?: number) =>
    request<ApiImage>(`/images/${id}/detect`, { method: 'POST', body: JSON.stringify({ reference, pitch_mm }) }),
  preset: (id: string, preset: Optics) =>
    request<ApiImage>(`/images/${id}/calibration`, { method: 'PUT', body: JSON.stringify({ preset }) }),
  original: (id: string) => `/api/images/${id}/original`,
  preview: (id: string) => `/api/images/${id}/preview?max_side=128`,
  rectify: (id: string) => `/api/images/${id}/standardized?mode=rectify&format=png`,
  frame: (paper: string, grid: boolean) => `/api/frame.pdf?paper=${paper}&grid=${grid}`,
  getImage: (id: string) => request<ApiImage>(`/images/${id}`),
  refine: (
    id: string,
    point: Pt,
    mode: RefineMode,
    target: Area | null,
    tolerance: number,
    detectHoles: boolean,
    end?: Pt,
    strategy: RefineStrategy = 'auto',
  ) =>
    request<{ regions: Region[]; warnings: ApiWarning[]; confidence?: number; spread_pct?: number; algorithm?: string }>(
      `/images/${id}/refine`,
      {
        method: 'POST',
        body: JSON.stringify({
          point: [point.x, point.y],
          mode,
          strategy,
          current: target && pairs(target.points),
          holes: target?.holes?.map(pairs),
          tolerance,
          detect_holes: detectHoles,
          box: end && pairs([point, end]),
        }),
      },
    ),
  series: (list: string[]) => request<SeriesReport>(`/series?${ids(list)}`),
  validationReportJson: (list: string[]) => request<Record<string, unknown>>(`/validation/report.json?${ids(list)}`),
  compareOperators: (list: string[], reportB: unknown) =>
    request<OperatorComparison>('/validation/compare', {
      method: 'POST',
      body: JSON.stringify({ image_ids: list, report_b: reportB }),
    }),
  exportXlsx: async (list: string[]) =>
    (await send(`/export.xlsx?${ids(list)}&tz=${-new Date().getTimezoneOffset()}`)).blob(),
  startBatch: (targets: string[], examples: string[], preset?: Optics) =>
    request<{ id: string }>('/batches', { method: 'POST', body: JSON.stringify({ targets, examples, preset }) }),
  batch: (id: string, cancel = false) => request<Batch>(`/batches/${id}`, { method: cancel ? 'DELETE' : 'GET' }),
  review: (id: string, status: Review['status'], reason = '') =>
    request<Review>(`/images/${id}/review`, { method: 'PUT', body: JSON.stringify({ status, reason }) }),

  // дата в таблице — по часам пользователя
  exportCsv: async (list: string[]) => (await send(`/export.csv?extended=true&${ids(list)}&tz=${-new Date().getTimezoneOffset()}`)).blob(),

  // «Сохранить файлы»: фото в общем масштабе с контурами и подписью. Одно фото — JPG, несколько — ZIP
  exportFiles: async (list: string[]) => (await send(`/export/files?${ids(list)}&tz=${-new Date().getTimezoneOffset()}`)).blob(),

  // Архив: CSV, отчёт JSON и фото в общем масштабе с сеткой 1 см
  exportZip: async (list: string[]) => (await send(`/export.zip?${ids(list)}`)).blob(),
}
