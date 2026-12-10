import { ArrowUp, ChevronRight, Folder, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { childFolders, folderAncestors, folderName, isInFolder, parentFolder } from '@/lib/folders'
import type { Photo } from '@/lib/types'
import { cn } from '@/lib/utils'

export type FolderBrowserProps = {
  folders: string[]
  currentFolder: string
  allPhotos: Photo[]
  onFolderOpen: (path: string) => void
  onFolderRemove: (path: string) => void
  removingFolder: boolean
}

export default function FolderBrowser({
  folders,
  currentFolder,
  allPhotos,
  onFolderOpen,
  onFolderRemove,
  removingFolder,
  compact = false,
}: FolderBrowserProps & { compact?: boolean }) {
  const breadcrumbRow = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const row = breadcrumbRow.current
    if (compact && row) row.scrollLeft = row.scrollWidth
  }, [compact, currentFolder])
  if (!folders.length && !currentFolder) return null

  const children = childFolders(folders, currentFolder)
  const crumbs = ['', ...folderAncestors(currentFolder)]
  const directCount = allPhotos.filter((p) => p.folderPath === currentFolder).length
  const openedFolder = folders.includes(currentFolder) ? currentFolder : null

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <nav aria-label="Путь к папке" className="flex min-w-0 items-center gap-1 border-b border-lab-sky/20 pb-1">
        {currentFolder && (
          <button
            type="button"
            onClick={() => onFolderOpen(parentFolder(currentFolder))}
            aria-label="На папку выше"
            title="На папку выше"
            className="flex size-9 shrink-0 items-center justify-center text-lab-text/75 outline-none transition-colors hover:bg-lab-blue/15 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue"
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </button>
        )}
        <ol
          ref={breadcrumbRow}
          className={cn(
            'flex min-w-0 flex-1 items-center font-mono text-xs text-lab-text/75',
            compact ? 'flex-nowrap overflow-x-auto [scrollbar-width:none]' : 'flex-wrap',
          )}
        >
          {crumbs.map((path, i) => (
            <li key={path} className={cn('flex min-w-0 max-w-full items-center', compact && 'max-w-48 shrink-0')}>
              {i > 0 && <ChevronRight className="size-3 shrink-0 text-lab-sky/60" aria-hidden="true" />}
              <button
                type="button"
                onClick={() => onFolderOpen(path)}
                aria-current={path === currentFolder ? 'page' : undefined}
                title={path || 'Библиотека'}
                className={cn(
                  'min-h-9 min-w-0 truncate px-1.5 text-left outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue',
                  path === currentFolder && 'font-medium text-white',
                )}
              >
                {folderName(path) || 'Библиотека'}
              </button>
            </li>
          ))}
        </ol>
        {openedFolder && (
          <button
            type="button"
            disabled={removingFolder}
            onClick={() => onFolderRemove(openedFolder)}
            aria-label={`Удалить текущую папку ${folderName(openedFolder)}`}
            title={`Удалить папку «${folderName(openedFolder)}»`}
            className="flex size-9 shrink-0 items-center justify-center border border-lab-red/35 text-[#FFB3BF] outline-none transition-colors enabled:hover:border-lab-red enabled:hover:bg-lab-red/18 focus-visible:ring-2 focus-visible:ring-lab-red disabled:opacity-45"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </nav>

      {children.length > 0 && (
        <div aria-label="Подпапки" className={cn('flex gap-2', compact ? 'overflow-x-auto pb-1' : 'flex-col')}>
          {children.map((path) => {
            const name = folderName(path)
            const count = allPhotos.filter((p) => isInFolder(p.folderPath, path)).length
            return (
              <div
                key={path}
                className={cn(
                  'group/folder flex min-h-11 min-w-0 border border-lab-sky/30 bg-lab-blue/5 transition-colors hover:border-lab-sky/55',
                  compact && 'w-52 shrink-0',
                )}
              >
                <button
                  type="button"
                  onClick={() => onFolderOpen(path)}
                  aria-label={`Открыть папку ${name}`}
                  title={`${path} · фото с подпапками: ${count}`}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left outline-none transition-colors hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue focus-visible:ring-inset"
                >
                  <Folder className="size-4.5 shrink-0 text-lab-sky" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-xs font-medium text-lab-text">{name}</span>
                    <span className="block text-[11px] text-lab-text/60">Фото: {count}</span>
                  </span>
                  <ChevronRight className="size-3.5 shrink-0 text-lab-sky/55" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={removingFolder}
                  onClick={() => onFolderRemove(path)}
                  aria-label={`Удалить папку ${name}`}
                  title={`Удалить папку «${name}»`}
                  className="flex w-10 shrink-0 items-center justify-center border-l border-lab-sky/20 text-lab-text/45 outline-none transition-colors enabled:hover:bg-lab-red/18 enabled:hover:text-[#FFB3BF] focus-visible:ring-2 focus-visible:ring-lab-red focus-visible:ring-inset disabled:opacity-40"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            )
          })}
        </div>
      )}
      {!directCount && !children.length && <p className="text-xs text-lab-text/65">Папка пуста. Добавьте в неё фото.</p>}
    </div>
  )
}
