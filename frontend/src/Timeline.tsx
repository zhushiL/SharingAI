import React, { useEffect, useRef, useState } from 'react';
import { resizeBounds, snapFrame } from './timelineMath';

import type { Seg as Segment } from './types';
type Props = {
  segments: Segment[];
  length: number;
  frame: number;
  selected: string | null;
  name: string;
  hint: string;
  snapEnabled: boolean;
  colorForLabel: (label: string) => string;
  onSeek: (frame: number) => void;
  onSelect: (segment: Segment, frame?: number) => void;
  onResize: (id: string, start: number, end: number) => void;
  showScrubber?: boolean;
  showPlayhead?: boolean;
  snapMarkers?: number[];
};
type Gesture = {
  kind: 'scrub' | 'resize';
  pointer: number;
  originX: number;
  moved: boolean;
  segment?: Segment;
  edge?: 'start' | 'end';
  min: number;
  max: number;
  value: number;
  snapped: boolean;
};

export function Timeline({
  segments,
  length,
  frame,
  selected,
  name,
  hint,
  snapEnabled,
  colorForLabel,
  onSeek,
  onSelect,
  onResize,
  showScrubber = true,
  showPlayhead = true,
  snapMarkers = [],
}: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const raf = useRef<number | null>(null);
  const [preview, setPreview] = useState<Gesture | null>(null);
  const [scrubPreview, setScrubPreview] = useState<{ value: number; snapped: boolean } | null>(
    null,
  );
  const scrubAlt = useRef(false);
  const callbacks = useRef({ onSeek });
  callbacks.current = { onSeek };
  useEffect(
    () => () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    },
    [],
  );

  function resolve(g: Gesture, event: React.PointerEvent) {
    const bounds = rail.current!.getBoundingClientRect();
    const scale = Math.max(1, length - 1) / Math.max(1, bounds.width);
    const raw =
      g.kind === 'resize'
        ? g.segment![g.edge!] + (event.clientX - g.originX) * scale
        : (event.clientX - bounds.left) * scale;
    const others = g.kind === 'resize' ? segments.filter((s) => s.id !== g.segment!.id) : segments;
    const candidates = [0, length - 1, ...others.flatMap((s) => [s.start, s.end]), ...snapMarkers];
    if (g.kind === 'resize') candidates.push(frame, g.min, g.max, g.segment![g.edge!]);
    const snapped = snapFrame(
      raw,
      candidates,
      length,
      bounds.width,
      snapEnabled && !event.altKey,
      g.min,
      g.max,
    );
    return {
      ...g,
      value: snapped.frame,
      snapped: snapped.snapped,
      moved: g.moved || Math.abs(event.clientX - g.originX) > 3,
    };
  }
  function renderGesture() {
    raf.current = null;
    const g = gesture.current;
    if (!g) return;
    setPreview({ ...g });
    if (g.kind === 'scrub') callbacks.current.onSeek(g.value);
  }
  function schedule() {
    if (raf.current === null) raf.current = requestAnimationFrame(renderGesture);
  }
  function begin(event: React.PointerEvent, segment?: Segment, edge?: 'start' | 'end') {
    if (event.button !== 0 || !rail.current) return;
    event.preventDefault();
    event.stopPropagation();
    const limits =
      segment && edge
        ? resizeBounds(segments, segment.id, edge, length)
        : { min: 0, max: length - 1 };
    let g: Gesture = {
      kind: edge ? 'resize' : 'scrub',
      pointer: event.pointerId,
      originX: event.clientX,
      moved: false,
      segment,
      edge,
      ...limits,
      value: edge ? segment![edge] : frame,
      snapped: false,
    };
    if (!edge) g = resolve(g, event);
    gesture.current = g;
    setPreview(g);
    rail.current.setPointerCapture(event.pointerId);
    if (!edge) onSeek(g.value);
  }
  function move(event: React.PointerEvent) {
    const g = gesture.current;
    if (!g || g.pointer !== event.pointerId) return;
    gesture.current = resolve(g, event);
    schedule();
  }
  function finish(event: React.PointerEvent, cancel = false) {
    const old = gesture.current;
    if (!old || old.pointer !== event.pointerId) return;
    const g = cancel ? old : resolve(old, event);
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    gesture.current = null;
    setPreview(null);
    if (rail.current?.hasPointerCapture(event.pointerId))
      rail.current.releasePointerCapture(event.pointerId);
    if (cancel) return;
    if (g.kind === 'scrub') {
      onSeek(g.value);
      if (g.segment && !g.moved) onSelect(g.segment, g.value);
    } else if (g.segment && g.value !== g.segment[g.edge!]) {
      onResize(
        g.segment.id,
        g.edge === 'start' ? g.value : g.segment.start,
        g.edge === 'end' ? g.value : g.segment.end,
      );
    }
  }
  function keySeek(event: React.KeyboardEvent) {
    const delta = event.shiftKey ? 30 : 1;
    let target: number | undefined;
    if (event.key === 'ArrowLeft') target = frame - delta;
    if (event.key === 'ArrowRight') target = frame + delta;
    if (event.key === 'Home') target = 0;
    if (event.key === 'End') target = length - 1;
    if (target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(Math.max(0, Math.min(length - 1, target)));
  }
  function keyResize(event: React.KeyboardEvent, segment: Segment, edge: 'start' | 'end') {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const limits = resizeBounds(segments, segment.id, edge, length);
    const delta = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowLeft' ? -1 : 1);
    const value = Math.max(
      limits.min,
      Math.min(
        limits.max,
        event.key === 'Home'
          ? limits.min
          : event.key === 'End'
            ? limits.max
            : segment[edge] + delta,
      ),
    );
    if (value === segment[edge]) return;
    onResize(
      segment.id,
      edge === 'start' ? value : segment.start,
      edge === 'end' ? value : segment.end,
    );
  }
  const shownFrame = preview?.kind === 'scrub' ? preview.value : frame;
  const guide = scrubPreview || preview;
  return (
    <div className="timeline-track active">
      <div className="track-name">
        <strong className="track-label">{name}</strong>
        <span>{hint}</span>
      </div>
      <div
        className={
          'track-rail ' + (!showScrubber ? 'without-scrubber ' : '') + (preview ? 'dragging' : '')
        }
        ref={rail}
        data-testid={'timeline-' + name.toLowerCase()}
        onPointerMove={move}
        onPointerUp={(event) => finish(event)}
        onPointerCancel={(event) => finish(event, true)}
        onLostPointerCapture={() => {
          gesture.current = null;
          setPreview(null);
        }}
        onPointerDown={(event) => begin(event)}
      >
        {showScrubber && (
          <input
            className="timeline-scrubber"
            type="range"
            step={1}
            min={0}
            max={length - 1}
            value={shownFrame}
            aria-label={`${name} 播放进度`}
            aria-valuetext={`第 ${shownFrame} 帧`}
            onKeyDown={keySeek}
            onPointerDown={(event) => {
              event.stopPropagation();
              scrubAlt.current = event.altKey;
            }}
            onPointerMove={(event) => {
              scrubAlt.current = event.altKey;
            }}
            onPointerUp={() => setScrubPreview(null)}
            onPointerCancel={() => setScrubPreview(null)}
            onBlur={() => setScrubPreview(null)}
            onChange={(event) => {
              const next = snapFrame(
                +event.target.value,
                [0, length - 1, ...segments.flatMap((s) => [s.start, s.end]), ...snapMarkers],
                length,
                event.currentTarget.getBoundingClientRect().width,
                snapEnabled && !scrubAlt.current,
              );
              setScrubPreview({ value: next.frame, snapped: next.snapped });
              onSeek(next.frame);
            }}
          />
        )}
        <div className="timeline-segments-lane">
          {segments.map((segment) => {
            const moving = preview?.kind === 'resize' && preview.segment?.id === segment.id;
            const start = moving && preview.edge === 'start' ? preview.value : segment.start;
            const end = moving && preview.edge === 'end' ? preview.value : segment.end;
            return (
              <div
                className={'timeline-segment ' + (selected === segment.id ? 'selected' : '')}
                key={segment.id}
                style={{
                  left: `${(start / length) * 100}%`,
                  width: `${((end - start + 1) / length) * 100}%`,
                  background: colorForLabel(segment.label),
                }}
                title={`${segment.label} · ${start}–${end} 帧`}
                onPointerDown={(event) => begin(event, segment)}
              >
                <button
                  className="segment-hit"
                  aria-label={`选择子任务 ${segment.label}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (event.detail === 0) onSelect(segment);
                  }}
                >
                  {segment.label}
                </button>
                {(['start', 'end'] as const).map((edge) => (
                  <span
                    key={edge}
                    role="slider"
                    tabIndex={0}
                    className={'resize-handle ' + edge}
                    aria-label={`${segment.label} ${edge === 'start' ? '开始' : '结束'}边界`}
                    aria-valuemin={resizeBounds(segments, segment.id, edge, length).min}
                    aria-valuemax={resizeBounds(segments, segment.id, edge, length).max}
                    aria-valuenow={edge === 'start' ? start : end}
                    onPointerDown={(event) => begin(event, segment, edge)}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => keyResize(event, segment, edge)}
                  />
                ))}
              </div>
            );
          })}
          {!segments.length && (
            <span className="track-placeholder">拖动播放头，选择当前段的结束位置</span>
          )}
        </div>
        {showPlayhead && (
          <span
            className="playhead"
            style={{ left: `${(shownFrame / Math.max(1, length - 1)) * 100}%` }}
          >
            <i />
          </span>
        )}
        {guide?.snapped && (
          <span
            className="snap-guide"
            style={{ left: `${(guide.value / Math.max(1, length - 1)) * 100}%` }}
          >
            <span>{guide.value} 帧</span>
          </span>
        )}
      </div>
    </div>
  );
}
