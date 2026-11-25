import { test } from 'node:test'
import assert from 'node:assert/strict'
import { childFolders, filesFromDrop, filesFromInput, isInFolder, readDirectory } from '../src/lib/folders.ts'

function photo(path: string) {
  const file = new File(['image'], path.split('/').at(-1)!, { type: 'image/jpeg' })
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

test('directory input keeps same-named photos separate and includes folders with non-image files', () => {
  const batch = filesFromInput([
    photo('Фото/Образец А/снимок.jpg'), photo('Фото/Образец Б/снимок.jpg'), photo('Фото/Заметки/README.txt'),
  ])
  assert.deepEqual(batch.roots, ['Фото'])
  assert.deepEqual(batch.files.map((entry) => entry.folderPath), ['Фото/Образец А', 'Фото/Образец Б', 'Фото/Заметки'])
  assert.deepEqual(childFolders(batch.folders, 'Фото'), ['Фото/Заметки', 'Фото/Образец А', 'Фото/Образец Б'])
  assert.deepEqual(childFolders(batch.folders, ''), ['Фото'])
})

test('loose files go into the open folder without being treated as a new folder import', () => {
  const batch = filesFromInput([new File(['image'], 'test.jpg')], 'Фото/Образец А')
  assert.deepEqual(batch.roots, [])
  assert.equal(batch.files[0].folderPath, 'Фото/Образец А')
  assert.equal(isInFolder('Фото/Образец А2', 'Фото/Образец А'), false)
  assert.equal(isInFolder('Фото/Образец А/Ракурсы', 'Фото/Образец А'), true)
})

test('folder navigation exposes one level at a time, sorted naturally', () => {
  const paths = ['Фото/10/Глубже', 'Фото/2', 'Другое/2', 'Фото/2']
  assert.deepEqual(childFolders(paths, 'Фото'), ['Фото/2', 'Фото/10'])
  assert.deepEqual(childFolders(paths, 'Фото/10'), ['Фото/10/Глубже'])
})

function handle(name: string, children: unknown[] = []) {
  return { kind: 'directory' as const, name, async *values() { yield* children as any[] } }
}

test('directory picker retains empty directories and arbitrary nesting', async () => {
  const result = await readDirectory(handle('Корень', [
    handle('Пустая'), handle('Образец', [handle('Ракурсы', [
      { kind: 'file', name: 'photo.jpg', getFile: async () => new File(['photo'], 'photo.jpg') },
    ])]),
  ]))
  assert.deepEqual(result.roots, ['Корень'])
  assert.deepEqual(result.folders, ['Корень', 'Корень/Пустая', 'Корень/Образец', 'Корень/Образец/Ракурсы'])
  assert.equal(result.files[0].folderPath, 'Корень/Образец/Ракурсы')
})

function fileEntry(name: string) {
  return { name, isFile: true, isDirectory: false, file: (success: (file: File) => void) => success(new File(['photo'], name)) }
}

function directoryEntry(name: string, batches: unknown[][]) {
  return { name, isFile: false, isDirectory: true, createReader: () => {
    let i = 0
    return { readEntries: (success: (entries: unknown[]) => void) => success(batches[i++] ?? []) }
  } }
}

function drop(entries: unknown[]) {
  return { files: [], items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry })) } as unknown as DataTransfer
}

test('dragged directory reads every batch, including more than 100 files and an empty subfolder', async () => {
  const result = await filesFromDrop(drop([
    directoryEntry('Фото', [
      Array.from({ length: 100 }, (_, i) => fileEntry(`${i}.jpg`)),
      [fileEntry('last.jpg'), directoryEntry('Пустая', [])],
    ]),
  ]))
  assert.equal(result.files.length, 101)
  assert.equal(result.files.at(-1)!.file.name, 'last.jpg')
  assert.deepEqual(result.folders, ['Фото', 'Фото/Пустая'])
  assert.deepEqual(result.roots, ['Фото'])
})

test('dragging loose files into a subfolder preserves the destination; directory roots remain separate', async () => {
  const result = await filesFromDrop(drop([fileEntry('loose.jpg'), directoryEntry('Imported', [[fileEntry('nested.jpg')]])]), 'Current/Nested')
  assert.deepEqual(result.files.map((entry) => entry.folderPath), ['Current/Nested', 'Imported'])
  assert.deepEqual(result.roots, ['Imported'])
})

test('fallback drop in browsers without entries keeps the current folder', async () => {
  const result = await filesFromDrop({ files: [new File(['photo'], 'photo.jpg')], items: [] } as unknown as DataTransfer, 'Фото/Ракурсы')
  assert.deepEqual(result.roots, [])
  assert.equal(result.files[0].folderPath, 'Фото/Ракурсы')
})

test('directory read failure is surfaced instead of silently importing a partial tree', async () => {
  await assert.rejects(readDirectory(handle('Root', [
    { kind: 'file', name: 'photo.jpg', getFile: async () => { throw new Error('Permission denied') } },
  ])), /Permission denied/)
})
