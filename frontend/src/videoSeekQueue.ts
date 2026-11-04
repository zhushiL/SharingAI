export type SeekableVideo = {
  currentTime: number;
  readyState: number;
  seeking: boolean;
  paused: boolean;
};

// Seek within the selected frame's presentation interval, avoiding float32
// timestamps that land a few microseconds before the intended frame.
export function previewTime(timestamp: number, start: number, end: number, fps: number) {
  return Math.max(start, Math.min(end - 0.001, start + timestamp + 0.5 / fps));
}

export class VideoSeekQueue {
  private target: number | null = null;
  private inFlight = false;
  private scheduled: number | null = null;
  private video: () => SeekableVideo | null;
  private requestFrame: (callback: () => void) => number;
  private cancelFrame: (id: number) => void;

  constructor(
    video: () => SeekableVideo | null,
    requestFrame: (callback: () => void) => number,
    cancelFrame: (id: number) => void,
  ) {
    this.video = video;
    this.requestFrame = requestFrame;
    this.cancelFrame = cancelFrame;
  }

  request(time: number) {
    this.target = time;
    this.schedule();
  }
  ready() {
    this.schedule();
  }
  settled() {
    this.inFlight = false;
    this.schedule();
  }
  reset() {
    if (this.scheduled !== null) this.cancelFrame(this.scheduled);
    this.scheduled = null;
    this.target = null;
    this.inFlight = false;
  }
  private schedule() {
    if (this.scheduled === null) this.scheduled = this.requestFrame(() => this.flush());
  }
  private flush() {
    this.scheduled = null;
    const video = this.video();
    if (
      !video ||
      !video.paused ||
      video.readyState < 1 ||
      video.seeking ||
      this.inFlight ||
      this.target === null
    )
      return;
    if (Math.abs(video.currentTime - this.target) < 0.00001) return;
    // Let each seek finish and become visible. New pointer events replace the
    // pending destination rather than repeatedly cancelling the decoder.
    this.inFlight = true;
    try {
      video.currentTime = this.target;
    } catch {
      this.inFlight = false;
    }
  }
}
