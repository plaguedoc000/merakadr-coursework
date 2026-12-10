import { test } from 'node:test'
import assert from 'node:assert/strict'
import { areaMm2, markerQuality, perimeterMm } from '../src/lib/geometry.ts'
import { formatSquareInput, formatSquareMm, parseSquareSizeInput } from '../src/lib/markerSize.ts'
import { calibrationSig, markerMmOf, squareSizeMmOf } from '../src/lib/measure.ts'
import type { Pt, Quad } from '../src/lib/types.ts'

test('parseSquareSizeInput accepts arbitrary mm and cm values with comma or dot', () => {
  assert.deepEqual(parseSquareSizeInput('10', 'mm'), { ok: true, mm: 10 })
  assert.deepEqual(parseSquareSizeInput('25,5', 'mm'), { ok: true, mm: 25.5 })
  assert.deepEqual(parseSquareSizeInput(' 12.25 ', 'mm'), { ok: true, mm: 12.25 })
  assert.deepEqual(parseSquareSizeInput('2,5', 'cm'), { ok: true, mm: 25 })
  assert.deepEqual(parseSquareSizeInput('0,05', 'cm'), { ok: true, mm: 0.5 })
  assert.deepEqual(parseSquareSizeInput('1000', 'cm'), { ok: true, mm: 10000 })
  assert.deepEqual(parseSquareSizeInput('10000', 'mm'), { ok: true, mm: 10000 })
})

test('parseSquareSizeInput rejects empty, non-numeric and out-of-range values', () => {
  assert.equal(parseSquareSizeInput('', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('abc', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('0', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('-10', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('0.49', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('10001', 'mm').ok, false)
  assert.equal(parseSquareSizeInput('0.04', 'cm').ok, false)
  assert.equal(parseSquareSizeInput('1000.1', 'cm').ok, false)
})

test('formatSquareInput and formatSquareMm format Russian decimals cleanly', () => {
  assert.equal(formatSquareInput(10, 'mm'), '10')
  assert.equal(formatSquareInput(25, 'cm'), '2,5')
  assert.equal(formatSquareInput(12.5, 'mm'), '12,5')
  assert.equal(formatSquareInput(12.5, 'cm'), '1,25')
  assert.equal(formatSquareMm(10), '10 мм')
  assert.equal(formatSquareMm(15.5), '15,5 мм')
  assert.equal(formatSquareMm(12.25), '12,25 мм')
})

test('arbitrary square marker scales area, perimeter, ppm and calibration signature accurately', () => {
  const marker: Quad = [
    { x: 100, y: 100 },
    { x: 200, y: 100 },
    { x: 200, y: 200 },
    { x: 100, y: 200 },
  ]
  const obj: Pt[] = [
    { x: 300, y: 100 },
    { x: 500, y: 100 },
    { x: 500, y: 300 },
    { x: 300, y: 300 },
  ]
  const a10 = areaMm2(obj, marker, 10)
  const a25 = areaMm2(obj, marker, 25)
  const a155 = areaMm2(obj, marker, 15.5)
  assert.ok(Math.abs(a10 - 400) < 1e-6)
  assert.ok(Math.abs(a25 - 2500) < 1e-6)
  assert.ok(Math.abs(a155 - 4 * 15.5 * 15.5) < 1e-6)
  assert.ok(Math.abs(perimeterMm(obj, marker, 25) - 200) < 1e-6)
  assert.ok(Math.abs(markerQuality(marker, 25).ppm - 4) < 1e-9)

  const sig10 = calibrationSig({ marker, segment: null, markerSizeMm: 10 })
  const sig25 = calibrationSig({ marker, segment: null, markerSizeMm: 25 })
  const sig155 = calibrationSig({ marker, segment: null, markerSizeMm: 15.5 })
  assert.notEqual(sig10, sig25)
  assert.notEqual(sig25, sig155)
})

test('squareSizeMmOf preserves selected square size even while segment calibration is active', () => {
  const segPhoto = {
    segment: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, mm: 50 },
    markerSizeMm: 35,
  }
  assert.equal(markerMmOf(segPhoto), 10)
  assert.equal(squareSizeMmOf(segPhoto), 35)
})
