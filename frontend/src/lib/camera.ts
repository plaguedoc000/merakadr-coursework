const GENERIC_CAMERA_NAME = /^(image|photo|img|picture|capture)(\.[^.]+)?$/i

// iOS Safari отдаёт каждый снимок с камеры под одним и тем же именем «image.jpg» —
// заменяем такие шаблонные имена на хронологические, чтобы снимки в папке не смешивались и шли по порядку
export function normalizeCameraFile(file: File, now: Date = new Date()): File {
  const name = file.name.trim()
  if (name && !GENERIC_CAMERA_NAME.test(name)) return file
  const extMatch = /\.([a-z0-9]+)$/i.exec(name)
  const ext = extMatch
    ? extMatch[1].toLowerCase()
    : file.type === 'image/png'
      ? 'png'
      : file.type === 'image/webp'
        ? 'webp'
        : file.type === 'image/heic' || file.type === 'image/heif'
          ? 'heic'
          : 'jpg'
  const d = Number.isFinite(file.lastModified) && file.lastModified > 0 ? new Date(file.lastModified) : now
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
  return new File([file], `снимок-${stamp}.${ext}`, {
    type: file.type || 'image/jpeg',
    lastModified: file.lastModified || d.getTime(),
  })
}
