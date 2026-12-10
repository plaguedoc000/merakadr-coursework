import { test } from 'node:test'
import assert from 'node:assert/strict'
import { areaTrend, isComparablePhoto, roundedAreaChange } from '../src/lib/areaComparison.ts'
import type { Photo } from '../src/lib/types.ts'

test('comparison only offers ready, calibrated photos with a closed contour', () => {
  const photo: Photo = {
    id: 'one',
    serverId: 'one',
    name: 'one.jpg',
    folderPath: '',
    url: 'one.jpg',
    width: 100,
    height: 100,
    status: 'ready',
    marker: [{ x: 1, y: 1 }, { x: 10, y: 1 }, { x: 10, y: 10 }, { x: 1, y: 10 }],
    segment: null,
    markerSource: 'manual',
    server: null,
    areas: [{ id: 'area', points: [{ x: 30, y: 30 }, { x: 50, y: 35 }, { x: 40, y: 55 }], closed: true }],
  }
  assert.equal(isComparablePhoto(photo), true)
  assert.equal(isComparablePhoto({ ...photo, areas: [] }), false)
  assert.equal(isComparablePhoto({ ...photo, areas: [{ ...photo.areas[0], closed: false }] }), false)
  assert.equal(isComparablePhoto({ ...photo, marker: null }), false)
  assert.equal(isComparablePhoto({ ...photo, status: 'loading' }), false)
})

test('comparison notices a reversal despite a net decrease from the first frame', () => {
  assert.equal(areaTrend([240, 180, 200]), 'mixed')
  assert.equal(areaTrend([240, 180, 180]), 'decreased')
  assert.equal(areaTrend([180, 180, 240]), 'increased')
  assert.equal(areaTrend([240]), null)
  assert.equal(areaTrend([0, 100]), null)
})

test('trend ignores changes hidden by rounding and captures cumulative changes', () => {
  assert.equal(roundedAreaChange(236.6, 236.7), 0)
  assert.equal(areaTrend([236.6, 236.7, 236.6]), 'steady')
  assert.equal(areaTrend([100, 100.04, 100.08]), 'increased')
})
