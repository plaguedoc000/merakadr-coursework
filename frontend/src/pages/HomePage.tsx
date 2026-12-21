import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useSearchParams } from 'react-router'
import { AlertTriangle, ImagePlus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import AppHeader from '@/components/AppHeader'
import CompareView from '@/components/CompareView'
import { useLaboratory } from '@/components/Laboratory'
import Editor from '@/components/Editor'
import EmptyState, { FolderEmptyState, LoadingState } from '@/components/EmptyState'
import PhotoList, { PhotoStrip } from '@/components/PhotoList'
import { Shell } from '@/components/Workspace'
import { api, type AuthState, type AuthUser } from '@/lib/api'
import { isComparablePhoto } from '@/lib/areaComparison'
import { compressForUpload } from '@/lib/compress'
import {
  directoryPicker,
  filesFromDrop,
  filesFromInput,
  folderAncestors,
  folderName,
  isInFolder,
  parentFolder,
  readDirectory,
  type FolderImport,
} from '@/lib/folders'
import { today } from '@/lib/format'
import { formatSquareMm } from '@/lib/markerSize'
import { areaSig, scaleOf, squareSizeMmOf } from '@/lib/measure'
import { normalizeCameraFile } from '@/lib/camera'
import { activeWorkspace, createPhoto, isImageFile, photoFromServer, scaleFromServer } from '@/lib/photos'
import { downloadBlob } from '@/lib/report'
import type { Photo, Tool } from '@/lib/types'
import { useMobile } from '@/lib/useMobile'
import { useServerSync } from '@/lib/useServerSync'

type Patch = Partial<Photo> | ((p: Photo) => Partial<Photo>)

export default function HomePage() {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [serverInfo, setServerInfo] = useState<{ offline: boolean; maxUploadMb: number }>({ offline: false, maxUploadMb: 1.0 })
  const [photos, setPhotos] = useState<Photo[]>([])
  const [folders, setFolders] = useState<string[]>([])
  const [searchParams, setSearchParams] = useSearchParams()
  const currentFolder = searchParams.get('folder') ?? ''
  const [readingFolder, setReadingFolder] = useState(false)
  const [importTotal, setImportTotal] = useState(0)
  const [removingFolder, setRemovingFolder] = useState<string | null>(null)
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<string | null>(null)
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [toolRequest, setToolRequest] = useState<{ tool: Tool; seq: number } | null>(null)
  // «Масштабирование»: picking — идёт выбор фото, picked — выбранные по порядку, normIds — уже приведённые
  const [picking, setPicking] = useState(false)
  const mobile = useMobile()
  const [picked, setPicked] = useState<string[]>([])
  const [normIds, setNormIds] = useState<string[] | null>(null)
  const [selectionFolder, setSelectionFolder] = useState(currentFolder)
  const [dragOver, setDragOver] = useState(false)
  const dragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const pendingFolderSaves = useRef(0)
  const pendingRemovals = useRef(new Map<string, { path: string; serverId: string | null; toastId: string | number }>())
  const currentGroup = activeWorkspace(auth?.user)

  const folderPhotos = useMemo(() => {
    const items = photos.filter((p) => p.folderPath === currentFolder)
    return currentFolder ? items.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true })) : items
  }, [photos, currentFolder])
  const allFolders = useMemo(() => [...new Set([...folders, ...photos.flatMap((p) => folderAncestors(p.folderPath))])], [folders, photos])
  const active = folderPhotos.find((p) => p.id === activeId) ?? folderPhotos[0] ?? null
  const comparablePhotos = useMemo(() => folderPhotos.filter(isComparablePhoto), [folderPhotos])
  const comparableById = useMemo(() => new Map(comparablePhotos.map((p) => [p.id, p])), [comparablePhotos])
  const comparableIdSet = useMemo(() => new Set(comparablePhotos.map((p) => p.id)), [comparablePhotos])
  const pickedPhotos = picked.map((id) => comparableById.get(id)).filter((p): p is Photo => p !== undefined)
  const pickedIds = pickedPhotos.map((p) => p.id)
  const normPhotos = (normIds ?? []).map((id) => comparableById.get(id)).filter((p): p is Photo => p !== undefined)
  const appliedIds = normPhotos.length >= 2 ? normPhotos.map((p) => p.id) : null

  const openFolder = useCallback(
    (path: string) => {
      setSearchParams((prev) => {
        if ((prev.get('folder') ?? '') === path) return prev
        const next = new URLSearchParams(prev)
        if (path) next.set('folder', path)
        else next.delete('folder')
        return next
      })
    },
    [setSearchParams],
  )

  if (selectionFolder !== currentFolder) {
    setSelectionFolder(currentFolder)
    setActiveId(pendingNavigation)
    setPendingNavigation(null)
    setPicking(false)
    setPicked([])
    setNormIds(null)
  }

  // Сбрасываем общий счётчик прогресс-бара, когда все фото текущей пачки догрузились
  const [syncingLibrary, setSyncingLibrary] = useState(false)
  const syncingRef = useRef(false)
  const photosRef = useRef(photos)
  photosRef.current = photos
  const loadingCount = photos.filter((p) => p.status === 'loading').length
  const loadingCountRef = useRef(loadingCount)
  useEffect(() => {
    loadingCountRef.current = loadingCount
  }, [loadingCount])
  useEffect(() => {
    if (!readingFolder && loadingCount === 0 && importTotal > 0) setImportTotal(0)
  }, [readingFolder, loadingCount, importTotal])

  const updatePhoto = useCallback((id: string, patch: Patch) => {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, ...(typeof patch === 'function' ? patch(p) : patch) } : p)))
  }, [])

  const sync = useServerSync(photos, updatePhoto)

  const photoFingerprint = (p: Photo) => {
    const areasSig = p.areas
      .filter((a) => a.closed && a.points.length >= 3)
      .map((a) => `${areaSig(a)}:${a.server?.areaMm2 ?? ''}`)
      .join(';')
    return `${p.name}|${p.folderPath}|${p.server?.sig ?? ''}|${areasSig}|${JSON.stringify(p.review)}`
  }

  const loadLibrary = useCallback(
    async (group: string, replace = false) => {
      try {
        const [{ images }, { folders: savedFolders }] = await Promise.all([api.listImages(group), api.listFolders(group)])
        const items = images.map(photoFromServer)
        if (replace) {
          sync.clear()
          items.forEach(({ photo, links }) => sync.register(photo, links))
          setFolders(savedFolders)
          setPhotos(items.map((i) => i.photo))
          setActiveId(null)
          setPicking(false)
          setPicked([])
          setNormIds(null)
        } else {
          setFolders((prev) => [...new Set([...prev, ...savedFolders])])
          items.forEach(({ photo, links }) => sync.register(photo, links))
          setPhotos((prev) => [...items.map((i) => i.photo).filter((p) => !prev.some((old) => old.serverId === p.serverId)), ...prev])
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Не удалось загрузить библиотеку')
      }
    },
    [sync],
  )

  // Фоновая и ручная синхронизация личной библиотеки между телефоном и компьютером
  const syncFromServer = useCallback(
    async (manual = false) => {
      const user = auth?.user
      if (!user || syncingRef.current) return
      if (!manual && (document.hidden || loadingCountRef.current > 0)) return
      const group = activeWorkspace(user)
      syncingRef.current = true
      if (manual) setSyncingLibrary(true)
      try {
        const [{ images }, { folders: savedFolders }] = await Promise.all([api.listImages(group), api.listFolders(group)])
        const pendingDeleteIds = new Set([...pendingRemovals.current.values()].map((e) => e.serverId).filter(Boolean))
        const hasInFlight = images.some((img) => img.status === 'uploaded' && !pendingDeleteIds.has(img.id))
        const serverItems = images
          .filter((img) => img.status !== 'uploaded' && !pendingDeleteIds.has(img.id))
          .map(photoFromServer)
        const serverById = new Map(serverItems.map((it) => [it.photo.serverId!, it]))

        const current = photosRef.current
        const seen = new Set<string>()
        let changed = false
        const next: Photo[] = []

        for (const local of current) {
          if (!local.serverId) {
            next.push(local)
            continue
          }
          const remote = serverById.get(local.serverId)
          if (!remote) {
            sync.forget(local.id)
            changed = true
            continue
          }
          seen.add(local.serverId)
          if (sync.isDirty(local) || photoFingerprint(local) === photoFingerprint(remote.photo)) {
            next.push(local)
          } else {
            const updated: Photo = { ...remote.photo, id: local.id }
            sync.register(updated, remote.links.map((l) => ({ ...l })))
            next.push(updated)
            changed = true
          }
        }

        const added: Photo[] = []
        for (const it of serverItems) {
          if (seen.has(it.photo.serverId!)) continue
          sync.register(it.photo, it.links)
          added.push(it.photo)
        }

        if (pendingFolderSaves.current === 0) {
          setFolders((prev) =>
            prev.length === savedFolders.length && prev.every((f, i) => f === savedFolders[i]) ? prev : savedFolders,
          )
        }

        if (added.length > 0 || changed) {
          setPhotos(added.length > 0 ? [...added, ...next] : next)
        }

        if (added.length > 0) {
          toast.success(
            added.length === 1
              ? 'Синхронизировано с другого устройства: +1 фото'
              : `Синхронизировано с другого устройства: +${added.length} фото`,
            { id: 'cross-device-sync' },
          )
        } else if (manual && !hasInFlight) {
          toast.success('Библиотека актуальна', { id: 'cross-device-sync' })
        }
        if (hasInFlight) {
          window.setTimeout(() => void syncFromServer(false), 600)
        }
      } catch (e) {
        if (manual) toast.error(e instanceof Error ? e.message : 'Не удалось обновить библиотеку')
      } finally {
        syncingRef.current = false
        if (manual) setSyncingLibrary(false)
      }
    },
    [auth?.user, sync],
  )

  useEffect(() => {
    if (!auth?.user) return
    const onFocus = () => void syncFromServer(false)
    const onVis = () => !document.hidden && void syncFromServer(false)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVis)
    const timer = window.setInterval(() => void syncFromServer(false), 5000)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVis)
      window.clearInterval(timer)
    }
  }, [auth?.user, syncFromServer])

  const restored = useRef(false)
  useEffect(() => {
    if (restored.current) return
    restored.current = true
    api
      .health()
      .then((h) => setServerInfo({ offline: !!h.offline, maxUploadMb: h.max_upload_mb ?? 1.0 }))
      .catch(() => {})
    api
      .me()
      .then((state) => {
        setAuth(state)
        return loadLibrary(activeWorkspace(state.user))
      })
      .catch(() => loadLibrary(activeWorkspace(null)))
  }, [loadLibrary])

  async function handleLoginSuccess(user: AuthUser, claimedImages: number) {
    setAuth((prev) => ({ user, flida_client_id: prev?.flida_client_id ?? null }))
    openFolder('')
    await loadLibrary(activeWorkspace(user), true)
    toast.success(claimedImages > 0 ? `Вы вошли: ${user.name}. Перенесено снимков: ${claimedImages}` : `Вы вошли: ${user.name}`)
  }

  async function handleLogout() {
    await sync.flush()
    await api.logout()
    setAuth((prev) => ({ user: null, flida_client_id: prev?.flida_client_id ?? null }))
    openFolder('')
    await loadLibrary(activeWorkspace(null), true)
    toast.success('Вы вышли из аккаунта')
  }

  const addFiles = useCallback(
    async (batch: FolderImport) => {
      if (removingFolder) {
        toast.info('Дождитесь удаления папки')
        return
      }
      const images = batch.files.filter(({ file }) => isImageFile(file))
      const paths = [...new Set([...batch.folders, ...images.flatMap(({ folderPath }) => folderAncestors(folderPath))])]
      if (paths.length) {
        pendingFolderSaves.current++
        try {
          const { folders: savedFolders } = await api.addFolders(currentGroup, paths)
          setFolders((prev) => [...new Set([...prev, ...savedFolders])])
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Не удалось сохранить структуру папок')
          return
        } finally {
          pendingFolderSaves.current--
        }
      }
      const destination = batch.roots.length ? (batch.roots.length === 1 ? batch.roots[0] : '') : (images[0]?.folderPath ?? currentFolder)
      if (batch.roots.length || images.length) openFolder(destination)
      if (!images.length) {
        if (paths.length) toast.info('Структура папок загружена. Поддерживаемых фото в ней нет')
        else if (batch.files.length) toast.error('Среди файлов нет фото. Выберите JPG, PNG, TIFF или HEIC')
        return
      }
      if (batch.files.length > images.length) toast.info(`Файлов других форматов пропущено: ${batch.files.length - images.length}`)
      const created = images.map(({ file, folderPath }) => createPhoto(file, folderPath))
      setImportTotal((prev) => prev + created.length)
      setPhotos((prev) => [...prev, ...created])
      setActiveId(created[0].id)
      setPicking(false)

      const failed: string[] = []
      let stacks = 0
      // Декодированные TIFF занимают до нескольких сотен МБ на кадр.
      const concurrency = images.some(({ file }) => /\.tiff?$/i.test(file.name) || file.type === 'image/tiff') ? 1 : 3
      let cursor = 0
      const worker = async () => {
        while (cursor < created.length) {
          const i = cursor++
          const photo = created[i]
          try {
            const {
              images: [image],
            } = await api.uploadImage(await compressForUpload(images[i].file, serverInfo.maxUploadMb), currentGroup, photo.folderPath)
            if (!image) throw new Error('Сервер не вернул загруженное фото')
            URL.revokeObjectURL(photo.url)
            const ready: Photo = {
              ...photo,
              serverId: image.id,
              name: image.filename,
              format: image.format,
              bitDepth: image.bit_depth,
              morePages: image.has_more_pages,
              url: image.urls.file,
              width: image.width,
              height: image.height,
              status: 'ready',
              ...scaleFromServer(image),
            }
            if (ready.morePages) stacks++
            sync.register(ready)
            updatePhoto(photo.id, ready)
          } catch (e) {
            URL.revokeObjectURL(photo.url)
            failed.push(`${photo.folderPath ? `${photo.folderPath}/` : ''}${photo.name} — ${e instanceof Error ? e.message : 'ошибка'}`)
            setPhotos((prev) => prev.filter((p) => p.id !== photo.id))
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, created.length) }, worker))
      const ok = created.length - failed.length
      if (stacks) toast.warning(`Многостраничных TIFF — ${stacks}. Для измерений открыта только первая страница.`)
      if (failed.length) toast.error(`Не удалось загрузить: ${failed.join('; ')}`)
      if (ok) toast.success(ok === 1 ? 'Фото добавлено' : `Добавлено фото: ${ok}`)
    },
    [updatePhoto, sync, currentFolder, currentGroup, openFolder, removingFolder, serverInfo.maxUploadMb],
  )

  // Вставка фото из буфера обмена
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.files ?? []).filter(isImageFile)
      if (files.length) void addFiles(filesFromInput(files, currentFolder))
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFiles, currentFolder])

  // Завершаем отложенные удаления при закрытии/перезагрузке вкладки
  useEffect(() => {
    function flushRemovals() {
      for (const [id, entry] of [...pendingRemovals.current]) {
        pendingRemovals.current.delete(id)
        if (!entry.serverId) continue
        fetch(`/api/images/${encodeURIComponent(entry.serverId)}`, { method: 'DELETE', keepalive: true }).catch(() => {})
      }
    }
    window.addEventListener('pagehide', flushRemovals)
    return () => window.removeEventListener('pagehide', flushRemovals)
  }, [])

  // C — сравнение серии, Esc — закрыть модалку или выйти из сравнения
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandler.current = (e: KeyboardEvent) => {
    if (document.querySelector('dialog[open]') || e.defaultPrevented) return
    if (confirmDeleteFolder) {
      if (e.key === 'Escape') setConfirmDeleteFolder(null)
      return
    }
    if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const key = e.key.toLowerCase()
    if (key === 'escape' && picking) setPicking(false)
    else if ((key === 'c' || key === 'с') && folderPhotos.length) {
      e.preventDefault()
      toggleScaleMode()
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function removePhoto(id: string) {
    const index = photos.findIndex((p) => p.id === id)
    const photo = photos[index]
    if (!photo) return
    if (removingFolder && isInFolder(photo.folderPath, removingFolder)) return
    if (photo.status === 'loading') {
      toast.info('Дождитесь завершения загрузки фото')
      return
    }
    const rest = photos.filter((p) => p.id !== id)
    setPhotos(rest)
    if (active?.id === id) {
      const siblings = folderPhotos.filter((p) => p.id !== id)
      const folderIndex = folderPhotos.findIndex((p) => p.id === id)
      setActiveId(siblings[Math.min(folderIndex, siblings.length - 1)]?.id ?? null)
    }
    setPicked((prev) => prev.filter((x) => x !== id))
    if (normIds?.includes(id)) {
      const left = normIds.filter((x) => x !== id)
      setNormIds(left.length >= 2 ? left : null)
    }
    const purge = () => {
      if (!pendingRemovals.current.delete(id) || !photo.serverId) return
      sync.forget(photo.id)
      api.deleteImage(photo.serverId).catch(() => {})
    }
    const toastId = toast(`Фото «${photo.name}» удалено`, {
      onAutoClose: purge,
      onDismiss: purge,
      action: {
        label: 'Вернуть',
        onClick: () => {
          if (!pendingRemovals.current.delete(id)) return
          setPhotos((prev) => {
            const next = [...prev]
            next.splice(Math.min(index, next.length), 0, photo)
            return next
          })
        },
      },
    })
    pendingRemovals.current.set(id, { path: photo.folderPath, serverId: photo.serverId, toastId })
  }

  function requestRemoveFolder(path: string) {
    if (removingFolder || !path) return
    const contained = photos.filter((photo) => isInFolder(photo.folderPath, path))
    if (readingFolder || pendingFolderSaves.current || contained.some((photo) => photo.status === 'loading')) {
      toast.info('Дождитесь завершения загрузки и обработки снимков')
      return
    }
    setConfirmDeleteFolder(path)
  }

  async function executeRemoveFolder(path: string) {
    setConfirmDeleteFolder(null)
    if (removingFolder || !path) return
    const contained = photos.filter((photo) => isInFolder(photo.folderPath, path))
    const pending = [...pendingRemovals.current].filter(([, entry]) => isInFolder(entry.path, path))
    setRemovingFolder(path)
    try {
      await api.deleteFolder(currentGroup, path)
      contained.forEach((photo) => sync.forget(photo.id))
      for (const [id, entry] of pending) {
        pendingRemovals.current.delete(id)
        sync.forget(id)
        toast.dismiss(entry.toastId)
      }
      setPhotos((previous) => previous.filter((photo) => !isInFolder(photo.folderPath, path)))
      setFolders((previous) => previous.filter((folder) => !isInFolder(folder, path)))
      const displayed = new URLSearchParams(window.location.search).get('folder') ?? ''
      if (isInFolder(displayed, path)) openFolder(parentFolder(path))
      toast.success(`Папка «${folderName(path)}» удалена из библиотеки`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось удалить папку')
    } finally {
      setRemovingFolder(null)
    }
  }

  function toggleScaleMode() {
    if (picking) {
      setPicking(false)
      return
    }
    if (!pickedIds.length && appliedIds) setPicked(appliedIds)
    setPicking(true)
  }

  function togglePick(photo: Photo) {
    if (!comparableById.has(photo.id)) return
    setPicked((previous) => {
      const current = previous.filter((id) => comparableById.has(id))
      return current.includes(photo.id) ? current.filter((id) => id !== photo.id) : [...current, photo.id]
    })
  }

  function movePicked(index: number, dir: -1 | 1) {
    const target = index + dir
    setPicked((prev) => {
      const list = prev.filter((id) => comparableById.has(id))
      if (target < 0 || target >= list.length) return list
      const next = [...list]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function editFromPick(id: string) {
    setPicking(false)
    setActiveId(id)
  }

  function pickAll() {
    const selected = new Set(pickedIds)
    const remaining = comparablePhotos.filter((photo) => !selected.has(photo.id))
    setPicked(remaining.length ? [...pickedIds, ...remaining.map((photo) => photo.id)] : [])
  }

  function applyScale() {
    if (pickedIds.length < 2) return
    setNormIds(pickedIds)
    setPicking(false)
  }

  function resetScale() {
    setNormIds(null)
    setPicking(false)
  }

  async function saveReport(subset?: Photo[]) {
    const source = subset ?? folderPhotos
    const ids = source.filter((p) => p.serverId && p.status === 'ready').map((p) => p.serverId!)
    if (!ids.length) {
      toast.error('Откройте папку с фото или добавьте снимки в текущую папку')
      return
    }
    if (!source.some((p) => p.areas.some((a) => a.closed))) {
      toast.error('Обведите хотя бы одну область: в отчёт попадают измерения')
      return
    }
    try {
      await sync.flush()
      downloadBlob(`отчёт-площадь-${today()}.csv`, await api.exportCsv(ids))
      toast.success('Таблица измерений сохранена в CSV')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось собрать отчёт')
    }
  }

  async function saveFiles(subset?: Photo[]) {
    const list = subset
      ? subset.filter((p) => p.serverId && p.status === 'ready')
      : appliedIds
        ? normPhotos.filter((p) => p.serverId && p.status === 'ready')
        : folderPhotos.filter((p) => p.serverId && p.status === 'ready')
    const ready = list.filter((p) => scaleOf(p))
    if (!list.length) {
      toast.error('Откройте папку с фото или добавьте снимки в текущую папку')
      return
    }
    if (!ready.length) {
      toast.error('Нет фото с эталоном — масштаб применить не к чему. Отметьте эталон (E)')
      return
    }
    const id = toast.loading(ready.length === 1 ? 'Готовим фото…' : `Готовим ${ready.length} фото в одном масштабе…`)
    try {
      await sync.flush()
      const blob = await api.exportFiles(ready.map((p) => p.serverId!))
      const stem = ready[0].name.replace(/\.[^.]+$/, '')
      downloadBlob(blob.type.includes('zip') ? `фото-в-масштабе-${today()}.zip` : `${stem}-в-масштабе.jpg`, blob)
      const skipped = list.length - ready.length
      toast.success(`Сохранено фото: ${ready.length}${skipped ? `. Без эталона пропущено: ${skipped}` : ''}`, { id })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось сохранить фото', { id })
    }
  }

  async function saveZip() {
    const list = appliedIds
      ? normPhotos.filter((p) => p.serverId && p.status === 'ready')
      : folderPhotos.filter((p) => p.serverId && p.status === 'ready')
    if (!list.length) {
      toast.error('Добавьте снимки в текущую папку, чтобы собрать архив')
      return
    }
    const id = toast.loading('Собираем полный архив (CSV, JSON и снимки с сеткой 1 см)…')
    try {
      await sync.flush()
      const blob = await api.exportZip(list.map((p) => p.serverId!))
      downloadBlob(`меракадр-архив-${today()}.zip`, blob)
      toast.success('Полный архив ZIP сохранён', { id })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось собрать архив ZIP', { id })
    }
  }

  function pickFiles() {
    fileInput.current?.click()
  }

  function takePhoto() {
    cameraInput.current?.click()
  }

  async function pickFolder() {
    const picker = directoryPicker()
    if (!picker) {
      folderInput.current?.click()
      return
    }
    setReadingFolder(true)
    try {
      const handle = await picker.call(window, { mode: 'read' })
      const batch = await readDirectory(handle)
      setReadingFolder(false)
      void addFiles(batch)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        toast.error(e instanceof Error ? e.message : 'Не удалось прочитать папку')
      }
    } finally {
      setReadingFolder(false)
    }
  }

  async function dropFiles(transfer: DataTransfer) {
    setReadingFolder(true)
    try {
      const batch = await filesFromDrop(transfer, currentFolder)
      setReadingFolder(false)
      void addFiles(batch)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось прочитать папку')
    } finally {
      setReadingFolder(false)
    }
  }

  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

  const List = mobile ? PhotoStrip : PhotoList
  const panel = (
    <List
      photos={folderPhotos}
      comparableIds={comparableIdSet}
      allPhotos={photos}
      folders={allFolders}
      currentFolder={currentFolder}
      onFolderOpen={openFolder}
      onFolderRemove={requestRemoveFolder}
      removingFolder={removingFolder !== null}
      readingFolder={readingFolder}
      importTotal={importTotal}
      activeId={active?.id ?? null}
      picking={picking}
      picked={pickedIds}
      normIds={appliedIds}
      onOpen={setActiveId}
      onToggle={togglePick}
      onEditFromPick={editFromPick}
      onRemove={removePhoto}
      onAdd={pickFiles}
      onAddFolder={pickFolder}
      onCapture={mobile ? takePhoto : undefined}
      onSelectAll={pickAll}
      onApply={applyScale}
      onReset={resetScale}
      onCancel={() => setPicking(false)}
    />
  )

  const activeScale = active ? scaleOf(active) : null
  const norm =
    active && activeScale && normPhotos.length >= 2 && normPhotos.includes(active)
      ? { list: normPhotos.map((p) => ({ width: p.width, height: p.height, ppm: scaleOf(p)!.ppm })), ppm: activeScale.ppm }
      : null

  const otherSquareSizes = useMemo(
    () =>
      active
        ? folderPhotos
            .filter((p) => p.id !== active.id && p.status === 'ready' && !p.segment && !p.server?.calibration?.reference)
            .map((p) => squareSizeMmOf(p))
        : [],
    [folderPhotos, active],
  )

  const applySquareSizeToFolder = useCallback(
    (mm: number) => {
      const targetIds = new Set(folderPhotos.filter((p) => p.status === 'ready' && !p.segment && !p.server?.calibration?.reference).map((p) => p.id))
      if (!targetIds.size) return
      setPhotos((prev) =>
        prev.map((p) => (targetIds.has(p.id) && squareSizeMmOf(p) !== mm ? { ...p, markerSizeMm: mm } : p)),
      )
      toast.success(`Сторона квадрата ${formatSquareMm(mm)} применена к ${targetIds.size} фото`, { id: 'folder-square-size' })
    },
    [folderPhotos],
  )

  const lab = useLaboratory({
    group: currentGroup,
    folder: currentFolder,
    photos,
    active,
    flush: sync.flush,
    replace: (image) => {
      const local = photosRef.current.find((p) => p.serverId === image.id)
      if (!local || sync.isDirty(local)) return
      const { photo, links } = photoFromServer(image)
      photo.id = local.id
      sync.register(photo, links)
      updatePhoto(local.id, photo)
    },
    onPatchMeta: (id, patch) => updatePhoto(id, patch),
    onReview: (id, review) => updatePhoto(id, { review }),
    open: (p) => {
      if (p.folderPath !== currentFolder) {
        setPendingNavigation(p.id)
        openFolder(p.folderPath)
      } else setActiveId(p.id)
    },
    onSelectTool: (tool) => setToolRequest((prev) => ({ tool, seq: (prev?.seq ?? 0) + 1 })),
  })

  async function saveXlsx(subset?: Photo[]) {
    const items = (subset ?? folderPhotos).filter((p) => p.serverId).map((p) => p.serverId!)
    if (!items.length) return
    try {
      await sync.flush()
      downloadBlob('merakadr_report.xlsx', await api.exportXlsx(items))
      toast.success('Отчёт Excel (.xlsx) сохранён')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось выгрузить Excel')
    }
  }

  function downloadOriginal() {
    if (!active?.serverId) return
    const a = document.createElement('a')
    a.href = api.original(active.serverId)
    a.download = active.name
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  let view
  if (picking) {
    view = (
      <CompareView
        photos={pickedPhotos}
        canCompare={comparablePhotos.length >= 2}
        onMove={movePicked}
        onSaveCsv={() => void saveReport(pickedPhotos)}
        onSaveXlsx={() => void saveXlsx(pickedPhotos)}
        onSaveFiles={() => void saveFiles(pickedPhotos)}
      />
    )
  } else if (!active) {
    view =
      currentFolder || allFolders.length ? (
        <FolderEmptyState path={currentFolder} onPick={pickFiles} onPickFolder={pickFolder} onCapture={mobile ? takePhoto : undefined} />
      ) : (
        <EmptyState onPick={pickFiles} onPickFolder={pickFolder} onCapture={mobile ? takePhoto : undefined} />
      )
  } else if (active.status === 'ready') {
    view = (
      <Editor
        key={active.id}
        photo={active}
        norm={norm}
        picking={picking}
        otherSquareSizes={otherSquareSizes}
        onApplySquareSizeToFolder={applySquareSizeToFolder}
        onOpenCalibration={() => lab.openPage('scale')}
        onOpenMetrics={() => lab.openPage('metrics')}
        reviewBanner={lab.reviewBanner}
        toolRequest={toolRequest}
        onChange={(fn) => updatePhoto(active.id, fn)}
      />
    )
  } else {
    view = <LoadingState photo={active} />
  }

  const folderDeleteCount = confirmDeleteFolder ? photos.filter((p) => isInFolder(p.folderPath, confirmDeleteFolder)).length : 0

  return (
    <div
      className="lab-bg flex h-dvh flex-col overflow-hidden overscroll-none text-lab-text lg:h-svh"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return
        dragDepth.current++
        setDragOver(true)
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragOver(false)
      }}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        dragDepth.current = 0
        setDragOver(false)
        void dropFiles(e.dataTransfer)
      }}
    >
      <AppHeader
        auth={auth}
        syncing={syncingLibrary}
        onLoginSuccess={(user, claimed) => void handleLoginSuccess(user, claimed)}
        onLogout={handleLogout}
        onSyncNow={() => syncFromServer(true)}
        picking={picking}
        normalized={!!appliedIds}
        hasPhotos={folderPhotos.length > 0}
        hasActivePhoto={!!active?.serverId}
        inFolder={!!currentFolder}
        comparableCount={comparablePhotos.length}
        batchRunning={lab.batchRunning}
        batchProgress={lab.batchProgress}
        onOpenBatch={() => lab.openPage('batch')}
        onOpenPrintFrame={() => lab.openPage('print')}
        onDownloadOriginal={downloadOriginal}
        onScale={toggleScaleMode}
        onSaveCsv={() => void saveReport()}
        onSaveXlsx={() => void saveXlsx()}
        onOpenValidation={() => lab.openPage('validation')}
        onSaveFiles={() => void saveFiles()}
        onSaveZip={() => void saveZip()}
        offline={serverInfo.offline}
      />
      <Shell panel={panel} hideRail={picking}>
        {view}
      </Shell>
      {lab.dialog}

      {/* Фирменное модальное окно подтверждения удаления папки вместо нативного window.confirm */}
      {confirmDeleteFolder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-folder-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-lab-bg/80 p-4 backdrop-blur-[2px]"
          onClick={() => setConfirmDeleteFolder(null)}
        >
          <div
            className="w-full max-w-md border border-lab-red/65 bg-[#0A0D22] p-5 shadow-[0_20px_60px_rgba(4,5,15,.95),0_0_32px_rgba(224,30,60,.25)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center border border-lab-red/60 bg-lab-red/15 text-lab-red" aria-hidden="true">
                <AlertTriangle className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 id="delete-folder-title" className="font-mono text-sm font-semibold tracking-[.06em] text-white">
                  УДАЛИТЬ ПАПКУ ИЗ БИБЛИОТЕКИ?
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-lab-text/80">
                  Папка <span className="font-medium text-white [overflow-wrap:anywhere]">«{folderName(confirmDeleteFolder)}»</span> будет удалена вместе со всеми подпапками и измерениями.
                </p>
                <p className="mt-1 font-mono text-xs text-lab-warn">
                  Будет удалено снимков: {folderDeleteCount}
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2 font-mono text-xs font-medium tracking-[.08em]">
              <button
                type="button"
                onClick={() => setConfirmDeleteFolder(null)}
                className="flex h-9 items-center border border-lab-sky/40 px-4 text-lab-text/80 transition-colors hover:border-lab-sky hover:bg-lab-blue/15 hover:text-white"
              >
                ОТМЕНА
              </button>
              <button
                type="button"
                onClick={() => void executeRemoveFolder(confirmDeleteFolder)}
                className="flex h-9 items-center gap-1.5 bg-lab-red px-4 font-semibold text-white shadow-[0_0_18px_rgba(224,30,60,.45)] hover:brightness-110"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                УДАЛИТЬ ПАПКУ
              </button>
            </div>
          </div>
        </div>
      )}

      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-lab-blue/15 p-6 backdrop-blur-[2px]">
          <div className="flex flex-col items-center gap-3 border-2 border-dashed border-lab-blue bg-lab-bg px-10 py-8 text-center shadow-[0_0_40px_rgba(81,112,255,.45)]">
            <ImagePlus className="size-8 text-lab-red" />
            <p className="font-mono text-sm font-medium tracking-[.08em]">ОТПУСТИТЕ, ЧТОБЫ ДОБАВИТЬ ФОТО ИЛИ ПАПКУ</p>
          </div>
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        accept="image/*,.tif,.tiff"
        multiple
        hidden
        aria-label="Выбрать фото"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          if (files.length) void addFiles(filesFromInput(files, currentFolder))
          e.target.value = ''
        }}
      />
      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        aria-label="Сделать фото на камеру"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []).map((f) => normalizeCameraFile(f))
          if (files.length) void addFiles(filesFromInput(files, currentFolder))
          e.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        aria-label="Выбрать папку"
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          void addFiles(filesFromInput(Array.from(e.target.files ?? [])))
          e.target.value = ''
        }}
      />
    </div>
  )
}
