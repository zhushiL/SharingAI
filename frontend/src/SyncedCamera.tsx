import { useCallback, useEffect, useRef, useState } from 'react';
import { cameraName } from './cameras';
import { FramePreview, useVideoPreview } from './VideoPreview';
import { previewTime } from './videoSeekQueue';

type Props = {
  camera: string;
  url: string;
  start: number;
  end: number;
  timestamp: number;
  frame: number;
  fps: number;
  playing: boolean;
  speed: number;
  frameUrl: string;
  onTogglePlay: () => void;
  side: 'left' | 'right';
};

export function SyncedCamera({
  camera,
  url,
  start,
  end,
  timestamp,
  frame,
  fps,
  playing,
  speed,
  frameUrl,
  onTogglePlay,
  side,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  const preview = useVideoPreview({
    videoRef,
    source: url,
    timestamp,
    start,
    end,
    fps,
    playing: playing && !blocked,
  });
  const latest = useRef({ playing, speed, timestamp, start, end, fps });
  latest.current = { playing, speed, timestamp, start, end, fps };
  const synchronize = useCallback(() => {
    const video = videoRef.current,
      current = latest.current;
    if (!video) return;
    video.playbackRate = current.speed;
    if (!current.playing) {
      video.pause();
      return;
    }
    if (video.readyState < 1) return;
    const target = previewTime(current.timestamp, current.start, current.end, current.fps);
    if (!video.seeking && Math.abs(video.currentTime - target) > 0.12) video.currentTime = target;
    if (video.paused)
      void video
        .play()
        .then(() => setBlocked(false))
        .catch(() => setBlocked(true));
  }, []);

  useEffect(() => {
    setBlocked(false);
    synchronize();
  }, [playing, speed, url, synchronize]);
  useEffect(() => {
    synchronize();
  }, [timestamp, synchronize]);
  useEffect(
    () => () => {
      videoRef.current?.pause();
    },
    [],
  );

  return (
    <div className={'camera-tile camera-tile-' + side} data-camera={camera}>
      <video
        ref={videoRef}
        src={url}
        muted
        playsInline
        preload="auto"
        poster={frameUrl.replace(/&frame=\d+$/, '&frame=0')}
        data-preview-updates={preview.updates}
        onLoadedMetadata={() => {
          preview.loadedMetadata();
          synchronize();
        }}
        onLoadedData={() => {
          preview.loadedData();
          synchronize();
        }}
        onSeeked={preview.seeked}
        onError={preview.error}
        onClick={onTogglePlay}
      />
      {preview.failed && (
        <FramePreview
          key={url}
          url={frameUrl}
          alt={`${cameraName(camera)}，第 ${frame} 帧`}
          onClick={onTogglePlay}
        />
      )}
      <span className="video-tag">
        <span />
        {cameraName(camera)}
      </span>
    </div>
  );
}
