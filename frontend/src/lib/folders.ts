export type ImportedFile = { file: File; folderPath: string }
export type FolderImport = { files: ImportedFile[]; folders: string[]; roots: string[] }

export const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const folderName = (path: string) => path.split('/').at(-1) ?? ''
export const isInFolder = (path: string, parent: string) => !parent || path === parent || path.startsWith(`${parent}/`)

export function folderAncestors(path: string): string[] {
  const parts = path ? path.split('/') : []
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

// Путь берём до сжатия: новый File с JPEG уже не содержит webkitRelativePath.
export function filesFromInput(files: File[], destination = ''): FolderImport {
  const entries = files.map((file) => ({
    file,
    folderPath: file.webkitRelativePath ? parentFolder(file.webkitRelativePath) : destination,
  }))
  return {
    files: entries,
    folders: [...new Set(entries.flatMap(({ folderPath }) => folderAncestors(folderPath)))],
    roots: [...new Set(files.filter((file) => file.webkitRelativePath).map((file) => file.webkitRelativePath.split('/')[0]))],
  }
}

export function childFolders(paths: string[], current: string) {
  return [...new Set(paths.flatMap(folderAncestors))]
    .filter((path) => parentFolder(path) === current)
    .sort((a, b) => folderName(a).localeCompare(folderName(b), 'ru', { numeric: true }))
}

// Современный выбор папки позволяет увидеть и совершенно пустые подпапки.
// В остальных браузерах используется input[webkitdirectory].
type DirectoryHandle = {
  kind: 'directory'
  name: string
  values: () => AsyncIterable<DirectoryHandle | { kind: 'file'; name: string; getFile: () => Promise<File> }>
}

export function directoryPicker() {
  return (window as Window & {
    showDirectoryPicker?: (options: { mode: 'read' }) => Promise<DirectoryHandle>
  }).showDirectoryPicker
}

export async function readDirectory(handle: DirectoryHandle): Promise<FolderImport> {
  const result: FolderImport = { files: [], folders: [], roots: [handle.name] }
  async function visit(dir: DirectoryHandle, path: string) {
    result.folders.push(path)
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') await visit(entry, `${path}/${entry.name}`)
      else result.files.push({ file: await entry.getFile(), folderPath: path })
    }
  }
  await visit(handle, handle.name)
  return result
}

// Считываем entries синхронно в обработчике drop, пока браузер не закрыл DataTransfer.
// readEntries отдаёт содержимое порциями (в Chromium обычно по 100 файлов).
export async function filesFromDrop(transfer: DataTransfer, destination = ''): Promise<FolderImport> {
  const fallback = Array.from(transfer.files)
  const entries = Array.from(transfer.items)
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.() ?? null)
  if (!entries.length || entries.some((entry) => !entry)) return filesFromInput(fallback, destination)
  const result: FolderImport = { files: [], folders: [], roots: entries.filter((entry) => entry!.isDirectory).map((entry) => entry!.name) }
  async function visit(entry: FileSystemEntry, parent: string) {
    if (entry.isDirectory) {
      const path = parent ? `${parent}/${entry.name}` : entry.name
      result.folders.push(path)
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
        if (!batch.length) break
        for (const child of batch) await visit(child, path)
      }
    } else {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      result.files.push({ file, folderPath: parent })
    }
  }
  for (const entry of entries) await visit(entry!, entry!.isDirectory ? '' : destination)
  return result
}
