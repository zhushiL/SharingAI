export type Interval = { id: string; start: number; end: number };

export function suggestedRange(segments: Interval[], frame: number, length: number) {
  if (!Number.isInteger(frame) || frame < 0 || frame >= length) return null;
  let start = 0;
  for (const segment of [...segments].sort((a, b) => a.start - b.start)) {
    if (segment.start <= frame && frame <= segment.end) return null;
    if (segment.end < frame) start = Math.max(start, segment.end + 1);
  }
  return { start, end: frame };
}

export function resizeBounds(
  segments: Interval[],
  id: string,
  edge: 'start' | 'end',
  length: number,
) {
  const ordered = [...segments].sort((a, b) => a.start - b.start);
  const index = ordered.findIndex((segment) => segment.id === id);
  if (index < 0) throw new Error('片段不存在');
  const segment = ordered[index];
  return edge === 'start'
    ? { min: index ? ordered[index - 1].end + 1 : 0, max: segment.end }
    : {
        min: segment.start,
        max: index + 1 < ordered.length ? ordered[index + 1].start - 1 : length - 1,
      };
}

export function snapFrame(
  raw: number,
  candidates: number[],
  length: number,
  width: number,
  enabled: boolean,
  min = 0,
  max = length - 1,
) {
  const frame = Math.max(min, Math.min(max, Math.round(raw)));
  if (!enabled || width <= 0) return { frame, snapped: false };
  const tolerance = (7 * Math.max(1, length - 1)) / width;
  let closest = frame,
    distance = Infinity;
  for (const candidate of candidates) {
    if (candidate < min || candidate > max) continue;
    const delta = Math.abs(candidate - frame);
    if (delta <= tolerance && delta < distance) {
      closest = candidate;
      distance = delta;
    }
  }
  return { frame: closest, snapped: distance < Infinity };
}
