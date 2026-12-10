import { test } from 'node:test'
import assert from 'node:assert/strict'
import { areaMm2, markerQuality, perimeterMm } from '../src/lib/geometry.ts'
import type { Pt, Quad } from '../src/lib/types.ts'

test('areaMm2 and perimeterMm never produce NaN or Infinity when polygon crosses homography horizon', () => {
  // Сильно скошенная трапеция: её линия горизонта проходит прямо по кадру
  const skewedMarker: Quad = [
    { x: 100, y: 100 },
    { x: 120, y: 100 },
    { x: 200, y: 160 },
    { x: 20, y: 160 },
  ]
  // Контур находится выше линии горизонта трапеции (w <= 0 в гомографии)
  const polygon: Pt[] = [
    { x: 90, y: 10 },
    { x: 130, y: 10 },
    { x: 130, y: 40 },
    { x: 90, y: 40 },
  ]
  const area = areaMm2(polygon, skewedMarker)
  const perim = perimeterMm(polygon, skewedMarker)
  assert.equal(Number.isFinite(area) && area > 0, true)
  assert.equal(Number.isFinite(perim) && perim > 0, true)
})

test('markerQuality safely handles collapsed zero-size quad', () => {
  const zero: Quad = [
    { x: 10, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 10 },
  ]
  const q = markerQuality(zero)
  assert.equal(q.ppm, 0)
  assert.equal(Number.isFinite(q.errorPct), true)
  assert.equal(areaMm2([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], zero), 0)
})
