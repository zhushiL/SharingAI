import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VideoSeekQueue, previewTime } from '../src/videoSeekQueue.ts';
function setup() {
  let callback = null,
    clock = 0;
  const assignments = [];
  const video = {
    readyState: 2,
    seeking: false,
    paused: true,
    get currentTime() {
      return clock;
    },
    set currentTime(time) {
      clock = time;
      this.seeking = true;
      assignments.push(time);
    },
  };
  const queue = new VideoSeekQueue(
    () => video,
    (fn) => {
      callback = fn;
      return 1;
    },
    () => {
      callback = null;
    },
  );
  return {
    video,
    queue,
    assignments,
    tick() {
      const fn = callback;
      callback = null;
      fn?.();
    },
    complete() {
      video.seeking = false;
      queue.settled();
    },
  };
}
test('continuous dragging displays intermediate seeks instead of waiting for a quiet period', () => {
  const x = setup();
  x.queue.request(1);
  x.tick();
  assert.deepEqual(x.assignments, [1]);
  x.queue.request(2);
  x.queue.request(3);
  x.tick();
  assert.deepEqual(x.assignments, [1]);
  x.complete();
  x.tick();
  assert.deepEqual(x.assignments, [1, 3]);
  x.queue.request(4);
  x.queue.request(5);
  x.complete();
  x.tick();
  assert.deepEqual(x.assignments, [1, 3, 5]);
});
test('latest final destination is kept while a decoder seek is pending', () => {
  const x = setup();
  x.queue.request(1);
  x.tick();
  for (let i = 2; i <= 100; i++) x.queue.request(i);
  x.tick();
  assert.deepEqual(x.assignments, [1]);
  x.complete();
  x.tick();
  assert.deepEqual(x.assignments, [1, 100]);
});
test('metadata loading retains the newest requested destination', () => {
  const x = setup();
  x.video.readyState = 0;
  x.queue.request(3);
  x.tick();
  x.queue.request(7);
  x.tick();
  assert.deepEqual(x.assignments, []);
  x.video.readyState = 1;
  x.queue.ready();
  x.tick();
  assert.deepEqual(x.assignments, [7]);
});
test('normal playback is not interrupted by preview requests', () => {
  const x = setup();
  x.video.paused = false;
  x.queue.request(5);
  x.tick();
  assert.deepEqual(x.assignments, []);
});
test('changing video source discards pending destinations', () => {
  const x = setup();
  x.queue.request(6);
  x.queue.reset();
  x.tick();
  assert.deepEqual(x.assignments, []);
  x.queue.request(2);
  x.tick();
  assert.deepEqual(x.assignments, [2]);
});
test('preview targets the chosen frame despite float32 timestamp rounding and episode offsets', () => {
  const timestamp = 3.299999952316284,
    target = previewTime(timestamp, 51.7333333333, 124.8333333333, 30);
  assert.ok(target > 51.7333333333 + 3.3 && target < 51.7333333333 + 3.3 + 1 / 30);
  assert.equal(previewTime(100, 10, 12, 30), 11.999);
});
