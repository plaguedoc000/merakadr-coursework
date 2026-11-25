import { ArrowUp, ChevronRight, Folder, FolderOpen } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { childFolders, folderAncestors, folderName, isInFolder, parentFolder } from '@/lib/folders'
import type { Photo } from '@/lib/types'
import { cn } from '@/lib/utils'

export type FolderBrowserProps = {
  folders: string[]
  currentFolder: string
  allPhotos: Photo[]
  onFolderOpen: (path: string) => void
}

export default function FolderBrowser({ folders, currentFolder, allPhotos, onFolderOpen, compact = false }: FolderBrowserProps & { compact?: boolean }) {
  const breadcrumbRow = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const row = breadcrumbRow.current
    if (compact && row) row.scrollLeft = row.scrollWidth
  }, [compact, currentFolder])
  if (!folders.length && !currentFolder) return null
  const children = childFolders(folders, currentFolder)
  const crumbs = ['', ...folderAncestors(currentFolder)]
  const directCount = allPhotos.filter((p) => p.folderPath === currentFolder).length

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <nav aria-label="Путь к папке" className="flex min-w-0 items-start gap-1 border-b border-lab-sky/20 pb-1">
        {currentFolder && (
          <button
            type="button"
            onClick={() => onFolderOpen(parentFolder(currentFolder))}
            aria-label="На папку выше"
            title="На папку выше"
            className="flex size-11 shrink-0 items-center justify-center text-lab-text/75 outline-none transition-colors hover:bg-lab-blue/15 hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue"
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </button>
        )}
        <ol ref={breadcrumbRow} className={cn('flex min-w-0 items-center font-mono text-xs text-lab-text/75', compact ? 'flex-nowrap overflow-x-auto [scrollbar-width:none]' : 'flex-wrap')}>
          {crumbs.map((path, i) => (
            <li key={path} className={cn('flex min-w-0 max-w-full items-center', compact && 'max-w-48 shrink-0')}>
              {i > 0 && <ChevronRight className="size-3 shrink-0 text-lab-sky/60" aria-hidden="true" />}
              <button
                type="button"
                onClick={() => onFolderOpen(path)}
                aria-current={path === currentFolder ? 'page' : undefined}
                title={path || 'Библиотека'}
                className={cn(
                  'min-h-11 min-w-0 truncate px-1.5 text-left outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-lab-blue',
                  path === currentFolder && 'text-white',
                )}
              >
                {folderName(path) || 'Библиотека'}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {children.length > 0 && (
        <div aria-label="Подпапки" className={cn('flex gap-2', compact ? 'overflow-x-auto pb-1' : 'flex-col')}>
          {children.map((path) => {
            const count = allPhotos.filter((p) => isInFolder(p.folderPath, path)).length
            return (
              <button
                key={path}
                type="button"
                onClick={() => onFolderOpen(path)}
                aria-label={`Открыть папку ${folderName(path)}`}
                title={`${path} · фото с подпапками: ${count}`}
                className={cn(
                  'flex min-h-12 min-w-0 items-center gap-3 border border-lab-sky/30 bg-lab-blue/5 px-3 py-2 text-left outline-none transition-colors hover:border-lab-blue hover:bg-lab-blue/15 focus-visible:ring-2 focus-visible:ring-lab-blue',
                  compact && 'w-48 shrink-0',
                )}
              >
                <Folder className="size-5 shrink-0 text-lab-sky" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs text-lab-text">{folderName(path)}</span>
                  <span className="block text-[11px] text-lab-text/65">Фото: {count}</span>
                </span>
                <ChevronRight className="size-3.5 shrink-0 text-lab-sky/60" aria-hidden="true" />
              </button>
            )
          })}
        </div>
      )}

      <div className="flex items-center gap-2 font-mono text-[11px] text-lab-text/65">
        <FolderOpen className="size-3.5 shrink-0 text-lab-sky" aria-hidden="true" />
        <span>{currentFolder ? 'В этой папке' : 'В корне библиотеки'}: {directCount} фото</span>
      </div>
      {!directCount && !children.length && <p className="text-xs text-lab-text/70">Папка пуста. Добавьте в неё фото.</p>}
    </div>
  )
}
