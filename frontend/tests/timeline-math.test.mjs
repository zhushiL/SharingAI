import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestedRange, resizeBounds, snapFrame } from '../src/timelineMath.ts';
const track = [
  { id: 'a', start: 0, end: 99 },
  { id: 'b', start: 100, end: 199 },
  { id: 'c', start: 300, end: 399 },
];
test('new annotation follows the preceding inclusive end and current playback frame', () => {
  assert.deepEqual(suggestedRange([], 75, 1000), { start: 0, end: 75 });
  assert.deepEqual(suggestedRange(track, 250, 1000), { start: 200, end: 250 });
  assert.deepEqual(suggestedRange(track, 999, 1000), { start: 400, end: 999 });
});
test('annotated frames cannot become a new overlapping interval', () => {
  for (const frame of [0, 99, 100, 199, 300, 399])
    assert.equal(suggestedRange(track, frame, 1000), null);
  assert.equal(suggestedRange(track, 1000, 1000), null);
});
test('boundary handles stop exactly before neighboring intervals', () => {
  assert.deepEqual(resizeBounds(track, 'b', 'start', 1000), { min: 100, max: 199 });
  assert.deepEqual(resizeBounds(track, 'b', 'end', 1000), { min: 100, max: 299 });
  assert.equal(snapFrame(900, [], 1000, 1000, false, 100, 299).frame, 299);
  assert.equal(snapFrame(-100, [], 1000, 1000, false, 100, 199).frame, 100);
});
test('single-frame intervals and episode edges remain legal', () => {
  const single = [{ id: 'one', start: 0, end: 0 }];
  assert.deepEqual(resizeBounds(single, 'one', 'start', 1), { min: 0, max: 0 });
  assert.deepEqual(resizeBounds(single, 'one', 'end', 1), { min: 0, max: 0 });
  assert.equal(snapFrame(20, [0], 1, 600, true).frame, 0);
});
test('magnet uses screen distance; Alt/off keeps the exact requested frame', () => {
  assert.deepEqual(snapFrame(503, [500], 1000, 1000, true), { frame: 500, snapped: true });
  assert.deepEqual(snapFrame(510, [500], 1000, 1000, true), { frame: 510, snapped: false });
  assert.deepEqual(snapFrame(503, [500], 1000, 1000, false), { frame: 503, snapped: false });
});
test('snapping never escapes the valid resize range', () => {
  assert.deepEqual(snapFrame(298, [300, 299], 1000, 1000, true, 100, 299), {
    frame: 299,
    snapped: true,
  });
  assert.equal(snapFrame(100, [99, 0], 1000, 1000, true, 100, 199).frame, 100);
});
