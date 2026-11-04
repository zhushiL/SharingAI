import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tripleCameras, cameraName, TRIPLE_VIEW } from '../src/cameras.ts';
const prefix = 'observation.images.';
test('finds left/head/right with repeated robot side prefixes', () => {
  const cameras = ['right_right_wrist', 'left_left_tactile_left', 'head', 'left_left_wrist'].map(
    (x) => prefix + x,
  );
  assert.deepEqual(tripleCameras(cameras), {
    left: prefix + 'left_left_wrist',
    head: prefix + 'head',
    right: prefix + 'right_right_wrist',
  });
});
test('finds canonical wrist names independent of input order', () => {
  assert.deepEqual(tripleCameras(['right_wrist', 'head', 'left_wrist'].map((x) => prefix + x)), {
    left: prefix + 'left_wrist',
    head: prefix + 'head',
    right: prefix + 'right_wrist',
  });
});
test('does not replace a missing head camera with a wrist or tactile camera', () => {
  assert.equal(
    tripleCameras(['left_wrist', 'right_wrist', 'left_tactile_left'].map((x) => prefix + x)),
    null,
  );
  assert.equal(tripleCameras(['head', 'left_wrist'].map((x) => prefix + x)), null);
});
test('supports explicitly named front camera and readable camera labels', () => {
  assert.equal(
    tripleCameras(['front', 'left_wrist', 'right_wrist'].map((x) => prefix + x)).head,
    prefix + 'front',
  );
  assert.equal(cameraName(prefix + 'left_left_wrist'), '左腕视角');
  assert.equal(cameraName(prefix + 'right_right_tactile_left'), '右手 · 左触觉');
  assert.ok(![prefix + 'head', prefix + 'left_wrist'].includes(TRIPLE_VIEW));
});
