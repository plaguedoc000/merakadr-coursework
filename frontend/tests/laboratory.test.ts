import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compressForUpload } from '../src/lib/compress.ts'
import { displayUnit, fmt, formatAreaMm2, formatLengthMm, pickScaleBar, units } from '../src/lib/format.ts'
import { segmentQuad } from '../src/lib/geometry.ts'
import { areaSig, calibrationSig, outline, totalsOf } from '../src/lib/measure.ts'
import { photoFromServer } from '../src/lib/photos.ts'
import type { ApiImage } from '../src/lib/api.ts'
import type { Photo, Quad } from '../src/lib/types.ts'

function rect(x: number, y: number, w: number): Quad {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + w },
    { x, y: y + w },
  ]
}

test('TIFF larger than 1 MB reaches the upload request unchanged', async () => {
  for (const [name, type] of [
    ['one.TIF', ''],
    ['two.tiff', 'image/tiff'],
  ]) {
    const source = new File([new Uint8Array(2_000_000)], name, { type })
    assert.equal(await compressForUpload(source), source)
  }
})

test('Uncalibrated area is excluded, nested holes and islands work during editing', () => {
  const shape = { id: 'first', points: rect(0, 0, 100), closed: true, holes: [rect(10, 10, 50), rect(20, 20, 20)] }
  const photo = { areas: [shape], marker: null, segment: null } as Photo
  assert.equal(totalsOf(photo).count, 0)
  photo.marker = rect(0, 0, 100)
  assert.ok(Math.abs(totalsOf(photo).mm2 - 79) < 0.00001)
  assert.ok(Math.abs(totalsOf(photo).perimeterMm - 68) < 0.00001)
  assert.notEqual(areaSig(shape), areaSig({ ...shape, holes: [] }))
  assert.equal(outline(shape).split('Z').length, 4)
})

test('Server reload preserves hole coordinates, source precision, decision, and metrics', () => {
  const data = {
    id: 'sample',
    filename: 'file.tif',
    width: 200,
    height: 200,
    format: 'TIFF',
    bit_depth: 16,
    review: { status: 'approved' },
    urls: { file: 'test.png' },
    calibration: {
      kind: 'square',
      method: 'manual',
      corners_px: [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
      ],
      px_per_mm: 10,
    },
    measurements: [
      {
        id: 'one',
        shape: 'polygon',
        points: [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 100],
        ],
        holes: [
          [
            [10, 10],
            [60, 10],
            [60, 60],
            [10, 60],
          ],
        ],
        area_mm2: 74.95,
        feret_min_mm: 10,
        warnings: [],
      },
    ],
  } as ApiImage
  const { photo, links } = photoFromServer(data)
  assert.equal(photo.review?.status, 'approved')
  assert.equal(photo.bitDepth, 16)
  assert.equal(photo.areas[0].server?.metrics?.feret_min_mm, 10)
  assert.equal(totalsOf(photo).mm2, 74.95)
  assert.equal(links[0].sig, areaSig(photo.areas[0]))
  photo.areas[0].holes = []
  assert.ok(Math.abs(totalsOf(photo).mm2 - 100) < 0.00001)
})

test('Microscopic distances remain distinct and nonzero', () => {
  const segment = { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, mm: 10 * units['нм'] }
  const photo = { marker: segmentQuad(segment), segment, areas: [{ points: rect(0, 0, 100), closed: true }] } as Photo
  const expected = segment.mm ** 2
  assert.ok(Math.abs(totalsOf(photo).mm2 / expected - 1) < 1e-6)
  assert.notEqual(fmt(expected), '0,0')
  assert.equal(displayUnit(segment.mm), 'нм')
  assert.notEqual(calibrationSig(photo), calibrationSig({ ...photo, segment: { ...segment, mm: 0.00002 } }))
})

test('Scale bars keep their true length from metres through nanometres', () => {
  for (const [ppm, label] of [
    [0.06, '1 м'],
    [8, '1 см'],
    [80, '1 мм'],
    [80000, '1 мкм'],
    [19400000, '2 нм'],
  ] as const) {
    const bar = pickScaleBar(ppm)
    assert.equal(bar.label, label)
    assert.ok(bar.px <= 80 && bar.px >= 30 && bar.px === bar.mm * ppm)
  }
})

test('formatLengthMm and formatAreaMm2 adapt units cleanly from nanometres to centimetres', () => {
  assert.equal(formatLengthMm(0.00001), '10 нм')
  assert.equal(formatLengthMm(0.001), '1 мкм')
  assert.equal(formatLengthMm(0.25), '250 мкм')
  assert.equal(formatLengthMm(86), '86 мм')
  assert.deepEqual(formatAreaMm2(0.00002), { value: '20,0', unit: 'мкм²', secondary: null })
  assert.deepEqual(formatAreaMm2(345.7), { value: '345,7', unit: 'мм²', secondary: '3,46 см²' })
})
