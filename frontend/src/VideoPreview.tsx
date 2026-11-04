import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { previewTime, VideoSeekQueue } from './videoSeekQueue';

type PreviewOptions = {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  source: string;
  timestamp: number;
  start: number;
  end: number;
  fps: number;
  playing: boolean;
};

export function useVideoPreview({
  videoRef,
  source,
  timestamp,
  start,
  end,
  fps,
  playing,
}: PreviewOptions) {
  const [failed, setFailed] = useState(false);
  const [updates, setUpdates] = useState(0);
  const queue = useMemo(
    () =>
      new VideoSeekQueue(
        () => videoRef.current,
        (callback) => requestAnimationFrame(callback),
        cancelAnimationFrame,
      ),
    [videoRef],
  );
  const target = useRef(0);
  target.current = previewTime(timestamp, start, end, fps);

  useLayoutEffect(() => {
    queue.reset();
    setFailed(false);
    setUpdates(0);
  }, [queue, source]);
  useEffect(() => {
    if (playing || failed || !source) queue.reset();
    else queue.request(target.current);
  }, [queue, source, timestamp, start, end, fps, playing, failed]);
  useEffect(() => () => queue.reset(), [queue]);

  return {
    failed,
    updates,
    loadedMetadata: () => {
      queue.request(target.current);
      queue.ready();
    },
    loadedData: () => queue.ready(),
    seeked: () => {
      setUpdates((count) => count + 1);
      queue.settled();
    },
    error: () => {
      queue.reset();
      setFailed(true);
    },
  };
}

// If a browser cannot decode the video, keep one JPEG request in flight and
// immediately follow it with the newest frame. Continuous dragging must not
// reset a debounce timer or cancel every unfinished image request.
export function FramePreview({
  url,
  alt,
  onClick,
}: {
  url: string;
  alt: string;
  onClick: () => void;
}) {
  const [display, setDisplay] = useState('');
  const latest = useRef(url),
    completed = useRef(''),
    busy = useRef(false);
  const alive = useRef(true),
    objectUrl = useRef(''),
    abort = useRef<AbortController | null>(null);
  const pump = useCallback(async function loadLatest() {
    if (!alive.current || busy.current || latest.current === completed.current) return;
    busy.current = true;
    const requested = latest.current;
    const controller = new AbortController();
    abort.current = controller;
    try {
      const response = await fetch(requested, { signal: controller.signal });
      if (!response.ok) throw new Error('预览帧读取失败');
      const next = URL.createObjectURL(await response.blob());
      if (!alive.current) {
        URL.revokeObjectURL(next);
        return;
      }
      const previous = objectUrl.current;
      objectUrl.current = next;
      setDisplay(next);
      completed.current = requested;
      if (previous) URL.revokeObjectURL(previous);
    } catch {
      // Leave the last decoded frame visible; a newer destination can retry.
      completed.current = requested;
    } finally {
      busy.current = false;
      if (alive.current && latest.current !== requested) void loadLatest();
    }
  }, []);
  useEffect(() => {
    latest.current = url;
    void pump();
  }, [url, pump]);
  useEffect(
    () => () => {
      alive.current = false;
      abort.current?.abort();
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    [],
  );
  return display ? (
    <img className="exact-image" src={display} alt={alt} onClick={onClick} />
  ) : (
    <span className="preview-wait">正在读取画面…</span>
  );
}
