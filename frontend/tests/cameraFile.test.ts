import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeCameraFile } from '../src/lib/camera.ts'

test('normalizeCameraFile renames generic mobile camera names to timestamped filenames', () => {
  const fixed = new Date(2026, 11, 11, 15, 32, 8)
  const ios = new File([new Uint8Array([1, 2, 3])], 'image.jpg', {
    type: 'image/jpeg',
    lastModified: fixed.getTime(),
  })
  const renamed = normalizeCameraFile(ios, fixed)
  assert.equal(renamed.name, 'снимок-2026-12-11_15-32-08.jpg')
  assert.equal(renamed.type, 'image/jpeg')
  assert.equal(renamed.size, 3)

  const heic = new File([new Uint8Array([4, 5])], 'PHOTO.HEIC', {
    type: 'image/heic',
    lastModified: fixed.getTime(),
  })
  assert.equal(normalizeCameraFile(heic, fixed).name, 'снимок-2026-12-11_15-32-08.heic')
})

test('normalizeCameraFile preserves already descriptive camera filenames', () => {
  const android = new File([new Uint8Array([9])], 'IMG_20261211_153208.jpg', { type: 'image/jpeg' })
  assert.equal(normalizeCameraFile(android), android)
})
