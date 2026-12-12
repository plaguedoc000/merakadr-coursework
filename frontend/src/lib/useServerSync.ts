import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { api, type ApiImage, type ApiMeasurement } from './api'
import { calibrationSig, markerMmOf, pointsSig, areaSig } from './measure'
import { scaleFromServer, type AreaLink } from './photos'
import type { Area, Photo } from './types'

type Patch = Partial<Photo> | ((p: Photo) => Partial<Photo>)

// Что уже лежит на сервере для одного фото: отпечаток калибровки, углов квадрата и областей
type Synced = { marker: string | null; cornersSig: string | null; areas: Map<string, { serverId: string; sig: string }> }

const DELAY = 400 // мс тишины после перетаскивания, прежде чем отправить изменения

const fromMeasurement = (markerSig: string, sig: string, m: ApiMeasurement): Area['server'] =>
  m.area_mm2 == null
    ? null
    : {
        sig: `${markerSig}|${sig}`,
        metrics: m,
        areaMm2: m.area_mm2,
        perimeterMm: m.perimeter_mm ?? 0,
        uncertaintyPct: m.uncertainty_pct ?? 0,
        warnings: m.warnings,
      }

const syncError = (e: unknown) => {
  toast.error(e instanceof Error ? e.message : 'Не удалось сохранить изменения на сервере', { id: 'sync-error' })
}

function photoPayloadSig(photo: Photo): string {
  const cal = calibrationSig(photo) ?? 'none'
  const areas = photo.areas
    .filter((a) => a.closed)
    .map((a) => `${a.id}:${areaSig(a)}`)
    .join('|')
  return `${cal}##${areas}`
}

// Отправляет на бэкенд изменения эталона и областей и забирает обратно точные площади.
// Запросы одного фото идут строго по очереди, чтобы площадь считалась по свежему эталону
export function useServerSync(photos: Photo[], updatePhoto: (id: string, patch: Patch) => void) {
  const photosRef = useRef(photos)
  const synced = useRef(new Map<string, Synced>())
  const timers = useRef(new Map<string, number>())
  const queues = useRef(new Map<string, Promise<void>>())
  // Последний снимок состояния фото, для которого уже запланирована или выполнена синхронизация
  const scheduled = useRef(new Map<string, string>())

  useEffect(() => {
    photosRef.current = photos
  }, [photos])

  useEffect(() => {
    const activeTimers = timers.current
    return () => {
      for (const timer of activeTimers.values()) window.clearTimeout(timer)
      activeTimers.clear()
    }
  }, [])

  const run = useCallback((photoId: string, job: () => Promise<void>) => {
    const next = (queues.current.get(photoId) ?? Promise.resolve()).then(job).catch(syncError)
    queues.current.set(photoId, next)
    return next
  }, [])

  // Обновляет расчёт по отправленным углам, сохраняя текущую рамку в редакторе.
  const applyImage = useCallback(
    (photoId: string, image: ApiImage, sentSig: string | null, sentCornersSig: string | null) => {
      const state = synced.current.get(photoId)
      if (!state) return
      const scale = scaleFromServer(image)
      const markerSig = scale.server ? (sentSig ?? scale.server.sig) : null
      state.marker = markerSig
      state.cornersSig = markerSig ? sentCornersSig : null
      const byServerId = new Map(image.measurements.map((m) => [m.id, m]))
      updatePhoto(photoId, (p) => ({
        review: null,
        markerSource: scale.markerSource,
        server: scale.server && { ...scale.server, sig: sentSig ?? scale.server.sig },
        areas: p.areas.map((a) => {
          if (!markerSig) return { ...a, server: null }
          const entry = state.areas.get(a.id)
          const m = entry && byServerId.get(entry.serverId)
          return m ? { ...a, intensity: m.intensity, server: fromMeasurement(markerSig, entry.sig, m) } : a
        }),
      }))
    },
    [updatePhoto],
  )

  // Запомнить фото, которое только что пришло с сервера (загрузка или восстановление после перезагрузки)
  const register = useCallback((photo: Photo, links: AreaLink[] = []) => {
    synced.current.set(photo.id, {
      marker: photo.server?.sig ?? null,
      cornersSig: photo.marker && !photo.segment && photo.server ? pointsSig(photo.marker) : null,
      areas: new Map(links.map((l) => [l.areaId, { serverId: l.serverId, sig: l.sig }])),
    })
    scheduled.current.set(photo.id, photoPayloadSig(photo))
  }, [])

  const reconcile = useCallback(
    async (photoId: string) => {
      const photo = photosRef.current.find((p) => p.id === photoId)
      const state = synced.current.get(photoId)
      if (!photo?.serverId || !state) return
      const id = photo.serverId

      // 1. эталон (квадрат или отрезок): пересчёт масштаба пересчитывает и все сохранённые области
      const calSig = calibrationSig(photo)
      const curCornersSig = photo.marker && !photo.segment ? pointsSig(photo.marker) : null
      if (calSig) {
        if (calSig !== state.marker) {
          if (photo.server?.sig === calSig) {
            // Калибровка уже сохранена на сервере напрямую (например, после «Автопоиска»)
            state.marker = calSig
            state.cornersSig = curCornersSig
          } else {
            const sizeOnly = !photo.segment && !!curCornersSig && !!state.marker && state.cornersSig === curCornersSig
            const image = photo.segment
              ? await api.setSegment(id, photo.segment)
              : sizeOnly
                ? await api.setMarkerSize(id, markerMmOf(photo))
                : await api.setCorners(id, photo.marker!, markerMmOf(photo))
            applyImage(photoId, image, calSig, curCornersSig)
          }
        }
      } else if (state.marker) {
        applyImage(photoId, await api.clearCalibration(id), null, null)
      }

      // 2. удалённые области
      const closed = photo.areas.filter((a) => a.closed)
      for (const [areaId, entry] of [...state.areas]) {
        if (closed.some((a) => a.id === areaId)) continue
        await api.deleteArea(id, entry.serverId)
        state.areas.delete(areaId)
        updatePhoto(photoId, { review: null })
      }

      // 3. новые и изменённые области: ошибка в одной области не должна мешать сохранить остальные
      let firstError: unknown = null
      for (const area of closed) {
        const sig = areaSig(area)
        const entry = state.areas.get(area.id)
        if (entry?.sig === sig) continue
        const label = `Область ${photo.areas.indexOf(area) + 1}`
        try {
          const m = entry ? await api.updateArea(id, entry.serverId, area) : await api.addArea(id, area, label)
          state.areas.set(area.id, { serverId: m.id, sig })
          const markerSig = state.marker
          updatePhoto(photoId, (p) => ({
            review: null,
            areas: p.areas.map((a) => (a.id === area.id ? {
              ...a, origin: m.origin, intensity: m.intensity, server: markerSig ? fromMeasurement(markerSig, sig, m) : null,
            } : a)),
          }))
        } catch (e) {
          firstError ??= e
        }
      }
      if (firstError) throw firstError
    },
    [applyImage, updatePhoto],
  )

  const needsSync = useCallback((photo: Photo) => {
    const state = synced.current.get(photo.id)
    if (!photo.serverId || !state || photo.status !== 'ready') return false
    if (calibrationSig(photo) !== state.marker) return true
    const closed = photo.areas.filter((a) => a.closed)
    if (closed.some((a) => state.areas.get(a.id)?.sig !== areaSig(a))) return true
    return [...state.areas.keys()].some((id) => !closed.some((a) => a.id === id))
  }, [])

  useEffect(() => {
    for (const photo of photos) {
      if (!needsSync(photo)) continue
      const snap = photoPayloadSig(photo)
      // Не сбрасываем таймер и не повторяем упавший запрос, пока именно это фото не изменилось
      if (scheduled.current.get(photo.id) === snap) continue
      scheduled.current.set(photo.id, snap)
      window.clearTimeout(timers.current.get(photo.id))
      timers.current.set(
        photo.id,
        window.setTimeout(() => {
          timers.current.delete(photo.id)
          run(photo.id, () => reconcile(photo.id))
        }, DELAY),
      )
    }
  }, [photos, needsSync, reconcile, run])

  // Дождаться, пока все изменения дойдут до сервера (перед выгрузкой отчёта)
  const flush = useCallback(async () => {
    for (const [photoId, timer] of [...timers.current]) {
      window.clearTimeout(timer)
      timers.current.delete(photoId)
      run(photoId, () => reconcile(photoId))
    }
    for (const photo of photosRef.current) {
      if (needsSync(photo)) {
        scheduled.current.set(photo.id, photoPayloadSig(photo))
        run(photo.id, () => reconcile(photo.id))
      }
    }
    await Promise.all(queues.current.values())
    if (photosRef.current.some(needsSync)) throw new Error('Сохранены не все изменения. Проверьте контуры и масштаб.')
  }, [needsSync, reconcile, run])

  const forget = useCallback((photoId: string) => {
    window.clearTimeout(timers.current.get(photoId))
    timers.current.delete(photoId)
    synced.current.delete(photoId)
    queues.current.delete(photoId)
    scheduled.current.delete(photoId)
  }, [])

  const clear = useCallback(() => {
    for (const timer of timers.current.values()) window.clearTimeout(timer)
    timers.current.clear()
    synced.current.clear()
    queues.current.clear()
    scheduled.current.clear()
  }, [])

  const isDirty = useCallback(
    (photo: Photo) => timers.current.has(photo.id) || needsSync(photo),
    [needsSync],
  )

  return useMemo(() => ({ register, flush, forget, clear, isDirty }), [register, flush, forget, clear, isDirty])
}
