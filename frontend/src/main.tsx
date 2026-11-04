import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Download,
  Folder,
  FolderOpen,
  Languages,
  Layers,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Plus,
  Redo2,
  Search,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  X,
  CheckCircle2,
  Circle,
  HardDrive,
  Activity,
  BookOpen,
  Video,
  Minimize2,
} from 'lucide-react';
import './style.css';
import { api } from './api';
import { useBrowserLifetime } from './browserLifetime';
import { Timeline } from './Timeline';
import { FramePreview, useVideoPreview } from './VideoPreview';
import { resizeBounds, suggestedRange } from './timelineMath';
import { cameraName, tripleCameras, TRIPLE_VIEW } from './cameras';
import { SyncedCamera } from './SyncedCamera';

import type { Seg, Ann, Dataset, Detail, View } from './types';
import { SignalPlot } from './SignalPlot';
const colors = [
  '#c4c4ef',
  '#eec395',
  '#b8d3b0',
  '#e7b4c7',
  '#a9cee0',
  '#e7d58d',
  '#bacbc2',
  '#cdb7d6',
];
let savedColors: Record<string, string> = {};
try {
  savedColors = JSON.parse(localStorage.getItem('sharingai.subtasks.colors') || '{}');
} catch {}
const assignedColors = new Map<string, string>(Object.entries(savedColors));
const color = (s: string) => {
  if (!assignedColors.has(s)) {
    const n = assignedColors.size;
    assignedColors.set(s, colors[n] || `hsl(${Math.round(n * 137.508) % 360} 40% 77%)`);
    localStorage.setItem(
      'sharingai.subtasks.colors',
      JSON.stringify(Object.fromEntries(assignedColors)),
    );
  }
  return assignedColors.get(s)!;
};
const timecode = (n: number) =>
  `${Math.floor(n / 60)
    .toString()
    .padStart(2, '0')}:${(n % 60).toFixed(2).padStart(5, '0')}`;
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
function IconButton({
  title,
  children,
  onClick,
  disabled = false,
  className = '',
}: {
  title: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      className={'icon-btn ' + className}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function App() {
  useBrowserLifetime();
  const [dataset, setDataset] = useState<Dataset | null>(null),
    [ep, setEp] = useState(0),
    [detail, setDetail] = useState<Detail | null>(null),
    [ann, setAnn] = useState<Ann>({
      revision: 0,
      segments: [],
      reviewed: false,
    });
  const [camera, setCamera] = useState(''),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1),
    [selected, setSelected] = useState<string | null>(null);
  const [autoRange, setAutoRange] = useState(true);
  const [start, setStart] = useState(0),
    [end, setEnd] = useState(0),
    [label, setLabel] = useState(''),
    [zh, setZh] = useState(''),
    [translation, setTranslation] = useState(''),
    [translationEngine, setTranslationEngine] = useState(''),
    [translator, setTranslator] = useState({ state: 'idle', message: '' }),
    [translating, setTranslating] = useState(false);
  const [saveState, setSaveState] = useState('saved'),
    [loadState, setLoadState] = useState(false),
    [search, setSearch] = useState(''),
    [filter, setFilter] = useState('all'),
    [view, setView] = useState<View>('workspace'),
    [toast, setToast] = useState(''),
    [error, setError] = useState('');
  const [pickingFolder, setPickingFolder] = useState(false),
    [isFullscreen, setIsFullscreen] = useState(false);
  const [modal, setModal] = useState<'open' | 'export' | 'help' | null>(null),
    [folderPath, setFolderPath] = useState(''),
    [browse, setBrowse] = useState<any>(null),
    [exportPath, setExportPath] = useState(''),
    [job, setJob] = useState<any>(null);
  const [history, setHistory] = useState<Ann[]>([]),
    [future, setFuture] = useState<Ann[]>([]),
    [showSignals, setShowSignals] = useState(false),
    [signals, setSignals] = useState<any>(null),
    [dim, setDim] = useState(0),
    [labelLibrary, setLabelLibrary] = useState<string[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null),
    stageRef = useRef<HTMLDivElement>(null),
    annRef = useRef(ann),
    frameRef = useRef(frame),
    saveQueue = useRef(Promise.resolve()),
    revisions = useRef<Record<string, number>>({}),
    loadSeq = useRef(0),
    openSeq = useRef(0),
    saveFailed = useRef(false),
    mounted = useRef(false);
  annRef.current = ann;
  frameRef.current = frame;
  const triple = tripleCameras(dataset?.cameras || []),
    multiView = camera === TRIPLE_VIEW && !!triple,
    primaryCamera = multiView ? triple!.head : camera;
  const current = dataset?.episodes.find((e) => e.id === ep),
    length = detail?.length || 1,
    fps = dataset?.fps || 30,
    segments = ann.segments,
    activeSegment = segments.find((s) => s.start <= frame && s.end >= frame),
    video = detail?.videos[primaryCamera];
  const preview = useVideoPreview({
    videoRef,
    source: video ? video.url + (multiView ? '#triple' : '#single') : '',
    timestamp: detail?.timestamps[frame] || 0,
    start: video?.start || 0,
    end: video?.end || 1,
    fps,
    playing,
  });
  const editingSegment = segments.find((s) => s.id === selected);
  const inferredRange = suggestedRange(segments, frame, length),
    rangeConflict = !selected && autoRange && !inferredRange;
  const editorDirty = editingSegment
    ? start !== editingSegment.start ||
      end !== editingSegment.end ||
      label !== editingSegment.label ||
      zh !== (editingSegment.zh || '')
    : Boolean(label.trim());
  const notify = (s: string) => setToast(s);
  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', update);
    update();
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await stageRef.current?.requestFullscreen();
    } catch {
      setError('当前浏览器无法进入全屏，请在浏览器中打开工作台重试');
    }
  }

  useEffect(() => {
    if (!selected && autoRange && inferredRange) {
      setStart(inferredRange.start);
      setEnd(inferredRange.end);
    }
  }, [frame, segments, length, selected, autoRange]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (dataset)
      localStorage.setItem('sharingai.subtasks.labels.' + dataset.id, JSON.stringify(labelLibrary));
  }, [labelLibrary, dataset?.id]);
  useEffect(() => {
    if (mounted.current) return;
    mounted.current = true;
    api('/bootstrap')
      .then((b) => {
        setTranslator(b.translator);
        const initial = localStorage.getItem('sharingai.subtasks.lastRoot') || b.suggestedRoot;
        if (initial) {
          setFolderPath(initial);
          openDataset(initial);
        } else {
          setModal('open');
          browseFolder('');
        }
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (translator.state !== 'downloading') return;
    const t = setInterval(
      () =>
        api('/translation/status')
          .then(setTranslator)
          .catch((e) => setError(e.message)),
      2000,
    );
    return () => clearInterval(t);
  }, [translator.state]);
  useEffect(() => {
    if (!job?.id || job.state !== 'running') return;
    const t = setInterval(
      () =>
        api('/jobs/' + job.id)
          .then((j) => setJob({ ...j, id: job.id }))
          .catch((e) => setError(e.message)),
      650,
    );
    return () => clearInterval(t);
  }, [job?.id, job?.state]);
  useEffect(() => {
    const stop = (e: BeforeUnloadEvent) => {
      if (saveState === 'saving' || saveState === 'error') {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [saveState]);
  async function openDataset(path: string) {
    const seq = ++openSeq.current;
    ++loadSeq.current;
    setLoadState(true);
    setError('');
    setPlaying(false);
    videoRef.current?.pause();
    try {
      await saveQueue.current;
      if (saveFailed.current) throw new Error('草稿保存失败，请先重试保存');
      const d = await api<Dataset>('/open', {
        method: 'POST',
        body: JSON.stringify({ root: path }),
      });
      if (seq !== openSeq.current) return;
      const prepared = await api<Detail>(`/datasets/${d.id}/episodes/${d.episodes[0].id}`);
      if (seq !== openSeq.current) return;
      setDataset(d);
      try {
        setLabelLibrary(
          JSON.parse(localStorage.getItem('sharingai.subtasks.labels.' + d.id) || '[]'),
        );
      } catch {
        setLabelLibrary([]);
      }
      localStorage.setItem('sharingai.subtasks.lastRoot', d.root);
      setCamera(tripleCameras(d.cameras) ? TRIPLE_VIEW : d.defaultCamera);
      setExportPath(d.root + '-annotated');
      setFolderPath(d.root);
      setModal(null);
      setView('workspace');
      await loadEpisode(d, d.episodes[0].id, prepared);
    } catch (e: any) {
      if (seq === openSeq.current) setError(e.message);
    } finally {
      if (seq === openSeq.current) setLoadState(false);
    }
  }
  async function loadEpisode(d: Dataset, id: number, prepared?: Detail) {
    setLoadState(true);
    const seq = ++loadSeq.current;
    videoRef.current?.pause();
    try {
      await saveQueue.current;
      if (saveFailed.current) throw new Error('草稿保存失败，请先重试保存');
      const result = prepared ?? (await api<Detail>(`/datasets/${d.id}/episodes/${id}`));
      if (seq !== loadSeq.current) return;
      revisions.current[`${d.id}:${id}`] = result.annotation.revision;
      setEp(id);
      setDetail(result);
      setAnn(result.annotation);
      annRef.current = result.annotation;
      setFrame(0);
      setPlaying(false);
      setSelected(null);
      setStart(0);
      setEnd(0);
      setAutoRange(true);
      setLabel('');
      setZh('');
      setTranslation('');
      setHistory([]);
      setFuture([]);
      setSignals(null);
      setSaveState('saved');
    } catch (e: any) {
      if (seq === loadSeq.current) setError(e.message);
    } finally {
      if (seq === loadSeq.current) setLoadState(false);
    }
  }
  function validate(segments: Seg[], reviewed = false) {
    let last = -1;
    for (const s of [...segments].sort((a, b) => a.start - b.start)) {
      if (!s.label.trim()) throw new Error('请填写子任务名称');
      if (
        !Number.isInteger(s.start) ||
        !Number.isInteger(s.end) ||
        s.start < 0 ||
        s.end < s.start ||
        s.end >= length
      )
        throw new Error(`帧区间须在 0–${length - 1} 内，且结束帧不早于开始帧`);
      if (s.start <= last) throw new Error('子任务存在重叠，请调整边界');
      last = s.end;
    }
    if (reviewed && segments.reduce((a, s) => a + s.end - s.start + 1, 0) !== length)
      throw new Error('请先补齐时间轴的灰色空白，再标记完成');
  }
  function persist(next: Ann) {
    if (!dataset) return;
    const d = dataset,
      id = ep,
      key = `${d.id}:${id}`;
    setSaveState('saving');
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const result = await api(`/datasets/${d.id}/episodes/${id}/annotations`, {
          method: 'PUT',
          body: JSON.stringify({ ...next, revision: revisions.current[key] }),
        });
        revisions.current[key] = result.revision;
        saveFailed.current = false;
        setSaveState('saved');
        setDataset((old) =>
          old?.id === d.id
            ? {
                ...old,
                episodes: old.episodes.map((e) =>
                  e.id === id
                    ? {
                        ...e,
                        reviewed: next.reviewed,
                        segments: next.segments.length,
                        covered:
                          next.segments.reduce((a, s) => a + s.end - s.start + 1, 0) / e.length,
                      }
                    : e,
                ),
              }
            : old,
        );
      } catch (e: any) {
        saveFailed.current = true;
        setSaveState('error');
        setError(e.message);
      }
    });
  }
  function change(segments: Seg[], reviewed = false, record = true) {
    try {
      validate(segments, reviewed);
      const next = {
        ...annRef.current,
        segments: [...segments].sort((a, b) => a.start - b.start),
        reviewed,
      };
      if (record) {
        const previous = copy(annRef.current);
        setHistory((h) => [...h.slice(-49), previous]);
        setFuture([]);
      }
      setAnn(next);
      annRef.current = next;
      persist(next);
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    }
  }
  function restore(direction: 'undo' | 'redo') {
    const stack = direction === 'undo' ? history : future;
    if (!stack.length) return;
    const next = stack[stack.length - 1];
    if (direction === 'undo') {
      setHistory(stack.slice(0, -1));
      setFuture((f) => [...f, copy(ann)]);
    } else {
      setFuture(stack.slice(0, -1));
      setHistory((h) => [...h, copy(ann)]);
    }
    change(next.segments, next.reviewed, false);
    setSelected(null);
    setAutoRange(true);
    setLabel('');
    setZh('');
    setTranslation('');
  }
  const seek = useCallback(
    (f: number) => {
      if (!Number.isFinite(f)) return;
      const target = Math.max(0, Math.min(length - 1, Math.round(f)));
      videoRef.current?.pause();
      setPlaying(false);
      setFrame(target);
    },
    [length],
  );
  function select(s: Seg, position = s.start) {
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      focused.matches('input,textarea,select,[contenteditable=true]')
    )
      focused.blur();
    setSelected(s.id);
    setAutoRange(false);
    setStart(s.start);
    setEnd(s.end);
    setLabel(s.label);
    setZh(s.zh || '');
    setTranslation('');
    seek(position);
  }
  function newSegment() {
    const range = suggestedRange(segments, frameRef.current, length);
    if (!range) {
      notify('当前帧已被标注，请将播放头移到灰色未标注区域，再新建片段');
      return;
    }
    setSelected(null);
    setAutoRange(true);
    setLabel('');
    setZh('');
    setTranslation('');
    setStart(range.start);
    setEnd(range.end);
  }
  function applySegment() {
    if (rangeConflict) {
      setError('当前帧已被标注，请将播放头移到未标注区域');
      return;
    }
    const s: Seg = {
      id: selected || crypto.randomUUID(),
      start,
      end,
      label: label.trim(),
      zh: zh.trim(),
    };
    const updated = selected ? segments.map((x) => (x.id === selected ? s : x)) : [...segments, s];
    if (change(updated)) {
      setSelected(s.id);
      setAutoRange(false);
      setLabel(s.label);
      setZh(s.zh);
      if (!labelLibrary.includes(s.label)) setLabelLibrary((l) => [...l, s.label]);
      notify(selected ? '片段已更新，草稿自动保存' : '已添加子任务');
    }
  }
  function clearSelection() {
    setSelected(null);
    setAutoRange(true);
    setLabel('');
    setZh('');
    setTranslation('');
  }
  useEffect(() => {
    if (!selected || modal) return;
    const outside = (event: PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        event.target.closest('.editor-panel,.timeline-segment,.segment-row,.track-name')
      )
        return;
      clearSelection();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [selected, modal]);
  function remove() {
    if (!selected) return;
    if (change(segments.filter((s) => s.id !== selected))) {
      clearSelection();
      notify('片段已删除 · 可撤销');
    }
  }
  function resize(id: string, s: number, e: number) {
    const track = annRef.current.segments,
      original = track.find((x) => x.id === id);
    if (!original) return;
    const startLimits = resizeBounds(track, id, 'start', length),
      endLimits = resizeBounds(track, id, 'end', length);
    const nextStart = Math.max(startLimits.min, Math.min(startLimits.max, s)),
      nextEnd = Math.max(endLimits.min, Math.min(endLimits.max, e));
    if (nextStart === original.start && nextEnd === original.end) return;
    const updated = track.map((x) => (x.id === id ? { ...x, start: nextStart, end: nextEnd } : x));
    if (change(updated) && id === selected) {
      setStart(nextStart);
      setEnd(nextEnd);
    }
  }
  async function togglePlay() {
    if (playing) {
      videoRef.current?.pause();
      return;
    }
    const v = videoRef.current;
    if (!v || !video) return;
    v.currentTime = video.start + (detail?.timestamps[frame === length - 1 ? 0 : frame] || 0);
    v.playbackRate = speed;
    try {
      await v.play();
      setPlaying(true);
    } catch {
      setError('浏览器无法播放此视频，可以继续使用逐帧查看。');
    }
  }
  useEffect(() => {
    if (!playing) return;
    let handle = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && video && detail) {
        const t = v.currentTime - video.start;
        let lo = 0,
          hi = detail.timestamps.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (detail.timestamps[mid] <= t) lo = mid;
          else hi = mid - 1;
        }
        setFrame(lo);
        if (v.currentTime >= Math.min(video.end - 0.02, video.start + length / fps - 0.02)) {
          v.pause();
          setFrame(length - 1);
          return;
        }
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, video, detail, length, fps]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        modal ||
        loadState ||
        view !== 'workspace' ||
        !dataset ||
        (e.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]')
      )
        return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seek(frameRef.current - (e.shiftKey ? 30 : 1));
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seek(frameRef.current + (e.shiftKey ? 30 : 1));
      } else if (e.key.toLowerCase() === 'i') {
        setAutoRange(false);
        setStart(frameRef.current);
      } else if (e.key.toLowerCase() === 'o') {
        setAutoRange(false);
        setEnd(frameRef.current);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        restore(e.shiftKey ? 'redo' : 'undo');
      } else if (e.key === 'Backspace' && selected) {
        e.preventDefault();
        remove();
      } else if (e.key === 'Escape') {
        clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, loadState, view, dataset, playing, frame, selected, ann, history, future]);
  async function translate() {
    if (!zh.trim()) return;
    setTranslating(true);
    try {
      const r = await api('/translate', { method: 'POST', body: JSON.stringify({ text: zh }) });
      setTranslation(r.text);
      setTranslationEngine(r.engine);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTranslating(false);
    }
  }
  async function pickFolder() {
    if (pickingFolder) return;
    setPickingFolder(true);
    setError('');
    try {
      const result = await api('/folder-picker', {
        method: 'POST',
        body: JSON.stringify({ root: folderPath }),
      });
      if (!result.cancelled) await browseFolder(result.path);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPickingFolder(false);
    }
  }
  async function pickExportFolder() {
    if (pickingFolder || job?.state === 'running') return;
    setPickingFolder(true);
    setError('');
    try {
      const current = exportPath.replace(/\/+$/, '');
      const separator = current.lastIndexOf('/');
      const name = current.slice(separator + 1) || 'dataset-annotated';
      const parent = separator >= 0 ? current.slice(0, separator) || '/' : '';
      const result = await api('/folder-picker', {
        method: 'POST',
        body: JSON.stringify({ root: parent, purpose: 'export' }),
      });
      if (!result.cancelled) setExportPath(`${result.path.replace(/\/+$/, '')}/${name}`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setPickingFolder(false);
    }
  }
  async function browseFolder(path: string) {
    try {
      const b = await api('/browse?path=' + encodeURIComponent(path));
      setBrowse(b);
      setFolderPath(b.path);
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function exportData() {
    await saveQueue.current;
    if (saveFailed.current) {
      setError('请先重试保存草稿');
      return;
    }
    if (!dataset) return;
    try {
      const r = await api(`/datasets/${dataset.id}/export`, {
        method: 'POST',
        body: JSON.stringify({ destination: exportPath }),
      });
      setJob({ id: r.job, state: 'running', progress: 0, message: '准备导出…' });
    } catch (e: any) {
      setError(e.message);
    }
  }
  function toggleSignals() {
    setShowSignals((v) => !v);
  }
  useEffect(() => {
    if (!showSignals || !dataset || loadState) return;
    let cancelled = false;
    setSignals(null);
    api(`/datasets/${dataset.id}/episodes/${ep}/signals`)
      .then((value) => {
        if (!cancelled) setSignals(value);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [showSignals, dataset?.id, ep, loadState]);
  const shownEpisodes =
    dataset?.episodes.filter(
      (e) =>
        (!search ||
          String(e.id).includes(search) ||
          e.task.toLowerCase().includes(search.toLowerCase())) &&
        (filter === 'all' ||
          (filter === 'done' && e.reviewed) ||
          (filter === 'todo' && !e.segments) ||
          (filter === 'draft' && e.segments && !e.reviewed)),
    ) || [];
  const completed = dataset?.episodes.filter((e) => e.reviewed).length || 0,
    annotated = dataset?.episodes.filter((e) => e.segments).length || 0;
  const covered = segments.reduce((a, s) => a + s.end - s.start + 1, 0) / length;
  const totalSegments = dataset?.episodes.reduce((a, e) => a + e.segments, 0) || 0;
  const allLabels = Array.from(
    new Set([...labelLibrary, ...(dataset?.subtasks || []), ...ann.segments.map((s) => s.label)]),
  );
  const frameUrl =
    dataset && primaryCamera
      ? `/api/datasets/${dataset.id}/episodes/${ep}/frame?camera=${encodeURIComponent(primaryCamera)}&frame=${frame}`
      : '';
  const frameUrlFor = (key: string) =>
    dataset
      ? `/api/datasets/${dataset.id}/episodes/${ep}/frame?camera=${encodeURIComponent(key)}&frame=${frame}`
      : '';
  const snapMarkers = ann.segments.flatMap((s) => [s.start, s.end]);
  return (
    <>
      <header className="topbar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setView('workspace');
          }}
        >
          <span className="brand-symbol">
            <i />
            <i />
            <i />
          </span>
          SharingAI<span className="brand-dot">β</span>
        </a>
        <nav>
          <button
            className={view === 'workspace' ? 'active' : ''}
            onClick={() => setView('workspace')}
          >
            标注工作台
          </button>
          <button
            className={view === 'overview' ? 'active' : ''}
            onClick={() => setView('overview')}
          >
            数据概览
          </button>
          <button className={view === 'labels' ? 'active' : ''} onClick={() => setView('labels')}>
            标签库
          </button>
        </nav>
        <div className="header-right">
          <span className="local-badge">
            <span />
            本地运行
          </span>
          <IconButton title="快捷键与说明" onClick={() => setModal('help')}>
            <CircleHelp size={18} />
          </IconButton>
          <button
            className="btn subtle"
            onClick={() => {
              setModal('open');
              browseFolder(dataset?.root || '');
            }}
          >
            <FolderOpen size={15} />
            打开数据集
          </button>
          <button className="btn dark" disabled={!dataset} onClick={() => setModal('export')}>
            导出数据集
            <ArrowUpRight size={16} />
          </button>
        </div>
      </header>
      <main>
        <div className="dataset-bar">
          <div className="dataset-ident">
            <span className="dataset-icon">
              <Folder size={20} />
            </span>
            <div>
              <strong title={dataset?.root}>{dataset?.name || '选择一个本地数据集'}</strong>
              <span>
                {dataset ? `${dataset.episodes.length} episodes` : '支持未标注和已标注的数据集'}
                <i /> {dataset ? `${dataset.fps} FPS` : 'LeRobot v3'}
                <i />
                {dataset ? `${dataset.cameras.length} 个视角` : 'LeRobot 子任务'}
              </span>
            </div>
          </div>
          <div className="dataset-progress">
            <div>
              <span>标注进度</span>
              <strong>
                {completed}
                <small> / {dataset?.episodes.length || 0}</small>
              </strong>
            </div>
            <div className="mini-progress">
              <i style={{ width: `${(completed / (dataset?.episodes.length || 1)) * 100}%` }} />
            </div>
            <span>{annotated - completed} 条草稿</span>
          </div>
          <button
            className={'save-status ' + saveState}
            onClick={() => {
              if (saveState === 'error') persist(ann);
            }}
          >
            {saveState === 'saving' ? (
              <Loader2 size={14} className="spin" />
            ) : saveState === 'error' ? (
              <Circle size={14} />
            ) : (
              <CheckCheck size={16} />
            )}{' '}
            {saveState === 'saving'
              ? '正在保存…'
              : saveState === 'error'
                ? '保存失败 · 重试'
                : '草稿已自动保存'}
          </button>
        </div>
        {dataset?.warnings.length ? (
          <div className="notice">
            读取提示：{dataset.warnings[0]}
            {dataset.warnings.length > 1 ? `（共 ${dataset.warnings.length} 条）` : ''}
          </div>
        ) : null}
        {view === 'workspace' ? (
          <div className={'workspace ' + (loadState ? 'is-loading' : '')}>
            <aside className="episode-panel">
              <div className="panel-heading">
                <h2>
                  Episodes <span>{dataset?.episodes.length || 0}</span>
                </h2>
                <SlidersHorizontal size={15} />
              </div>
              <label className="search">
                <Search size={15} />
                <input
                  placeholder="搜索 episode"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <kbd>⌕</kbd>
              </label>
              <div className="episode-filters">
                {[
                  ['all', '全部'],
                  ['todo', '未标注'],
                  ['draft', '草稿'],
                  ['done', '完成'],
                ].map(([k, t]) => (
                  <button
                    className={filter === k ? 'active' : ''}
                    onClick={() => setFilter(k)}
                    key={k}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <div className="episode-list">
                {shownEpisodes.map((e) => (
                  <button
                    key={e.id}
                    className={'episode-item ' + (ep === e.id ? 'selected' : '')}
                    disabled={loadState}
                    onClick={() => dataset && loadEpisode(dataset, e.id)}
                  >
                    <span
                      className={'ep-status ' + (e.reviewed ? 'done' : e.segments ? 'draft' : '')}
                    >
                      {e.reviewed ? (
                        <Check size={12} />
                      ) : e.segments ? (
                        <span />
                      ) : (
                        <Circle size={9} />
                      )}
                    </span>
                    <span>
                      <strong>Episode {String(e.id).padStart(3, '0')}</strong>
                      <small>
                        {timecode(e.duration)} <i /> {e.length.toLocaleString()} 帧
                      </small>
                    </span>
                    <span className="ep-end">
                      {ep === e.id ? (
                        <ArrowUpRight size={15} />
                      ) : e.segments ? (
                        <em>{e.segments}</em>
                      ) : null}
                    </span>
                  </button>
                ))}
                {!shownEpisodes.length && (
                  <div className="empty-list">
                    {dataset ? '没有匹配的 episode' : '打开数据集后开始标注'}
                  </div>
                )}
              </div>
              <div className="episode-footer">
                <span className="status-dot" />
                保存在本机，原数据保持完整
              </div>
            </aside>
            <section className="center-panel">
              <div className="viewer-card">
                <div className="viewer-heading">
                  <div>
                    <span className="ep-kicker">CURRENT EPISODE</span>
                    <strong>
                      Episode {String(ep).padStart(3, '0')}
                      <span className={'pill ' + (ann.reviewed ? 'green' : '')}>
                        {ann.reviewed ? '已完成' : ann.segments.length ? '标注中' : '待标注'}
                      </span>
                    </strong>
                  </div>
                  <label className="camera-select">
                    <Video size={15} />
                    <span className="camera-select-label">
                      {multiView ? '三视角同步' : cameraName(camera)}
                    </span>
                    <ChevronDown size={13} />
                    <select
                      value={camera}
                      onChange={(e) => {
                        videoRef.current?.pause();
                        setPlaying(false);
                        setCamera(e.target.value);
                      }}
                      aria-label="相机视角"
                    >
                      {dataset?.cameras.map((k) => (
                        <option key={k} value={k}>
                          {cameraName(k)}
                        </option>
                      ))}
                      <option value={TRIPLE_VIEW} disabled={!triple}>
                        {triple ? '三视角 · 左腕 / 头部 / 右腕' : '三视角（需要头部及左右腕相机）'}
                      </option>
                    </select>
                  </label>
                </div>
                <div
                  className={'video-stage ' + (multiView ? 'multi-view-stage' : '')}
                  ref={stageRef}
                  onDoubleClick={(e) => {
                    if (!(e.target as HTMLElement).closest('button')) void toggleFullscreen();
                  }}
                >
                  {video ? (
                    <>
                      {multiView && triple && detail && (
                        <SyncedCamera
                          key={triple.left}
                          camera={triple.left}
                          {...detail.videos[triple.left]}
                          timestamp={detail.timestamps[frame] || 0}
                          frame={frame}
                          fps={fps}
                          playing={playing}
                          speed={speed}
                          frameUrl={frameUrlFor(triple.left)}
                          onTogglePlay={togglePlay}
                          side="left"
                        />
                      )}
                      <div
                        key={primaryCamera}
                        className="camera-tile camera-tile-head"
                        data-camera={primaryCamera}
                      >
                        <video
                          ref={videoRef}
                          data-master="true"
                          src={video.url}
                          playsInline
                          preload="auto"
                          poster={frameUrl.replace(/&frame=\d+$/, '&frame=0')}
                          data-preview-updates={preview.updates}
                          onLoadedMetadata={preview.loadedMetadata}
                          onLoadedData={preview.loadedData}
                          onSeeked={preview.seeked}
                          onPlay={() => setPlaying(true)}
                          onPause={() => setPlaying(false)}
                          onEnded={() => setPlaying(false)}
                          onError={preview.error}
                          onClick={togglePlay}
                        />
                        {preview.failed && (
                          <FramePreview
                            key={video.url}
                            url={frameUrl}
                            alt={`${cameraName(primaryCamera)}，第 ${frame} 帧`}
                            onClick={togglePlay}
                          />
                        )}
                        <span className="video-tag">
                          <span />
                          {cameraName(primaryCamera)}
                        </span>
                      </div>
                      {multiView && triple && detail && (
                        <SyncedCamera
                          key={triple.right}
                          camera={triple.right}
                          {...detail.videos[triple.right]}
                          timestamp={detail.timestamps[frame] || 0}
                          frame={frame}
                          fps={fps}
                          playing={playing}
                          speed={speed}
                          frameUrl={frameUrlFor(triple.right)}
                          onTogglePlay={togglePlay}
                          side="right"
                        />
                      )}
                      <span className="video-resolution">
                        FRAME {String(frame).padStart(5, '0')}
                      </span>
                      {activeSegment && (
                        <div className="video-caption">
                          <i style={{ background: color(activeSegment.label) }} />
                          {activeSegment.label}
                        </div>
                      )}
                      <IconButton
                        title={isFullscreen ? '退出全屏' : '全屏视频'}
                        className="fullscreen"
                        onClick={() => void toggleFullscreen()}
                      >
                        {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
                      </IconButton>
                      {loadState && (
                        <div className="video-loading">
                          <Loader2 className="spin" /> 正在读取 episode
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="video-empty">
                      <div className="empty-art">
                        <Video size={40} />
                        <span>✳</span>
                      </div>
                      <h3>下一段学习，从这里开始。</h3>
                      <p>打开 LeRobot v3 文件夹，查看动作并添加子任务。</p>
                      <button
                        className="btn peach"
                        onClick={() => {
                          setModal('open');
                          browseFolder('');
                        }}
                      >
                        <FolderOpen size={16} />
                        打开本地数据集
                      </button>
                    </div>
                  )}
                </div>
                <div className="playback">
                  <div className="playback-left">
                    <IconButton title="上一帧 ←" onClick={() => seek(frame - 1)} disabled={!detail}>
                      <ChevronLeft size={19} />
                    </IconButton>
                    <IconButton
                      title={playing ? '暂停 Space' : '播放 Space'}
                      className="play-button"
                      onClick={togglePlay}
                      disabled={!video}
                    >
                      {playing ? (
                        <Pause size={17} fill="currentColor" />
                      ) : (
                        <Play size={17} fill="currentColor" />
                      )}
                    </IconButton>
                    <IconButton title="下一帧 →" onClick={() => seek(frame + 1)} disabled={!detail}>
                      <ChevronRight size={19} />
                    </IconButton>
                    <span className="timecode">
                      {timecode(detail?.timestamps[frame] || 0)}
                      <small> / {timecode(length / fps)}</small>
                    </span>
                  </div>
                  <div className="playback-right">
                    <label className="frame-number">
                      <input
                        type="number"
                        aria-label="当前帧"
                        min={0}
                        max={length - 1}
                        value={frame}
                        onChange={(e) => seek(+e.target.value)}
                      />
                      <span>/ {length - 1} f</span>
                    </label>
                    <select
                      aria-label="播放速度"
                      value={speed}
                      onChange={(e) => setSpeed(+e.target.value)}
                    >
                      {[0.25, 0.5, 1, 1.5, 2].map((s) => (
                        <option value={s} key={s}>
                          {s}×
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="scrub-wrap">
                  <input
                    aria-label="视频进度"
                    type="range"
                    min={0}
                    max={length - 1}
                    value={frame}
                    onChange={(e) => seek(+e.target.value)}
                    style={
                      {
                        '--progress': `${(frame / Math.max(1, length - 1)) * 100}%`,
                      } as React.CSSProperties
                    }
                  />
                </div>
                <div className="task-line">
                  <span>TASK</span>
                  <p>{current?.task || '选择 episode 查看任务描述'}</p>
                </div>
              </div>
              <div className="timeline-card">
                <div className="timeline-heading">
                  <div>
                    <h2>子任务时间轴</h2>
                    <span>
                      {segments.length} 段 <i /> 覆盖 {Math.round(covered * 100)}%
                    </span>
                  </div>
                  <div className="timeline-tools">
                    <IconButton
                      title="撤销 ⌘Z"
                      onClick={() => restore('undo')}
                      disabled={!history.length}
                    >
                      <Undo2 size={15} />
                    </IconButton>
                    <IconButton
                      title="重做 ⇧⌘Z"
                      onClick={() => restore('redo')}
                      disabled={!future.length}
                    >
                      <Redo2 size={15} />
                    </IconButton>
                  </div>
                </div>
                <div className="ruler">
                  <span />
                  {Array.from({ length: 6 }, (_, i) => (
                    <span key={i}>{timecode((i * (length - 1)) / fps / 5)}</span>
                  ))}
                </div>
                <div className="timeline-tracks">
                  {' '}
                  <Timeline
                    showPlayhead={false}
                    snapMarkers={snapMarkers}
                    snapEnabled={true}
                    colorForLabel={color}
                    segments={ann.segments}
                    length={length}
                    frame={frame}
                    selected={selected}
                    name="SUBTASK"
                    hint="子任务"
                    onSeek={seek}
                    onSelect={select}
                    onResize={resize}
                  />
                  <div className="shared-cursor" aria-hidden="true">
                    <span
                      className="playhead"
                      style={{ left: `${(frame / Math.max(1, length - 1)) * 100}%` }}
                    >
                      <i />
                    </span>
                  </div>
                </div>
                <div className="timeline-bottom">
                  <span>
                    <span className="gap-dot" />
                    灰色区域尚未标注
                  </span>
                </div>
                <div className="segments-heading">
                  <span>
                    片段列表 <small className="layer-indicator">SUBTASK · 子任务</small>
                  </span>
                  <button className="text-btn" onClick={newSegment} disabled={!dataset}>
                    <Plus size={14} />
                    新增片段
                  </button>
                </div>
                <div className="segment-list">
                  {segments.map((s, i) => (
                    <button
                      className={'segment-row ' + (s.id === selected ? 'active' : '')}
                      key={s.id}
                      onClick={() => select(s)}
                    >
                      <span className="segment-index" style={{ background: color(s.label) }}>
                        {String(i + 1).padStart(2, '0')}
                      </span>
                      <span className="segment-name">
                        {s.label}
                        {s.zh && <small>{s.zh}</small>}
                      </span>
                      <span className="segment-time">
                        {timecode(s.start / fps)}—{timecode(s.end / fps)}
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                  {!segments.length && (
                    <div className="segments-empty">
                      <span className="empty-spark">✳</span>
                      <div>
                        <strong>把连续的动作，分成有意义的步骤。</strong>
                        <p>播放视频，按 I / O 选择区间，在右侧填写子任务。</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <button
                className={'signals-toggle ' + (showSignals ? 'active' : '')}
                onClick={toggleSignals}
                disabled={!dataset}
              >
                <Activity size={15} /> Action / State 曲线{' '}
                <span>
                  {showSignals ? '收起' : '展开'}
                  <ChevronDown size={13} />
                </span>
              </button>
              {showSignals && (
                <div className="signals-card">
                  <div>
                    <strong>动作与状态</strong>
                    <label>
                      维度{' '}
                      <select
                        aria-label="信号维度"
                        value={dim}
                        onChange={(e) => setDim(+e.target.value)}
                      >
                        {Array.from({ length: signals?.rows?.[0]?.action?.length || 1 }, (_, i) => (
                          <option key={i} value={i}>
                            {i} · {signals?.features?.action?.names?.[i] || `dimension ${i}`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="signal-legend">
                      <i />
                      action <i />
                      state
                    </span>
                  </div>
                  {signals ? (
                    <SignalPlot data={signals.rows} dim={dim} length={length} frame={frame} />
                  ) : (
                    <span className="muted">读取信号中…</span>
                  )}
                </div>
              )}
            </section>
            <aside className="editor-panel">
              <div className="panel-heading">
                <h2>{selected ? '编辑片段' : '创建片段'}</h2>
                <span className="editor-badge">SUBTASK</span>
              </div>
              <div className="editor-content">
                <div className="field-heading">
                  <label>时间区间</label>
                  <span>包含首尾帧</span>
                </div>
                <div className="range-fields">
                  <label>
                    <span>
                      开始帧 <kbd>I</kbd>
                    </span>
                    <input
                      aria-label="开始帧"
                      type="number"
                      min={0}
                      max={length - 1}
                      value={start}
                      onChange={(e) => {
                        setAutoRange(false);
                        setStart(+e.target.value);
                      }}
                    />
                    <button
                      onClick={() => {
                        setAutoRange(false);
                        setStart(frame);
                      }}
                    >
                      设为当前帧
                    </button>
                  </label>
                  <span className="range-arrow">→</span>
                  <label>
                    <span>
                      结束帧 <kbd>O</kbd>
                    </span>
                    <input
                      aria-label="结束帧"
                      type="number"
                      min={0}
                      max={length - 1}
                      value={end}
                      onChange={(e) => {
                        setAutoRange(false);
                        setEnd(+e.target.value);
                      }}
                    />
                    <button
                      onClick={() => {
                        setAutoRange(false);
                        setEnd(frame);
                      }}
                    >
                      设为当前帧
                    </button>
                  </label>
                </div>
                <div className="range-summary">
                  {timecode(start / fps)} — {timecode(end / fps)}
                  <span>
                    {Math.max(0, end - start + 1)} 帧 ·{' '}
                    {(Math.max(0, end - start + 1) / fps).toFixed(2)}s
                  </span>
                </div>
                {!selected && rangeConflict && (
                  <div className="range-assist conflict">当前帧已被标注，请移到未标注区域</div>
                )}
                {!selected && !autoRange && (
                  <div className="range-assist">
                    <button onClick={() => setAutoRange(true)}>恢复自动区间</button>
                  </div>
                )}
                <label className="field-label" htmlFor="subtask-label">
                  子任务名称 <span>English</span>
                </label>
                <textarea
                  id="subtask-label"
                  className="label-input"
                  rows={3}
                  placeholder="Describe this step in English"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
                {allLabels.length > 0 && (
                  <div className="label-suggestions">
                    {allLabels
                      .filter((x) => !label || x.toLowerCase().includes(label.toLowerCase()))
                      .slice(0, 4)
                      .map((x) => (
                        <button key={x} onClick={() => setLabel(x)}>
                          <span style={{ background: color(x) }} />
                          {x}
                        </button>
                      ))}
                  </div>
                )}
                <button
                  className="btn peach apply-btn"
                  disabled={!dataset || loadState || !label.trim() || rangeConflict}
                  onClick={applySegment}
                >
                  {selected ? <Check size={16} /> : <Plus size={16} />}{' '}
                  {selected ? '更新这段子任务' : '添加这段子任务'}
                </button>
                <div className="editor-hint">
                  {editorDirty ? (
                    <>
                      <span>尚未应用的修改</span>
                      <button
                        onClick={() => {
                          if (editingSegment) select(editingSegment);
                          else {
                            setLabel('');
                            setZh('');
                            setTranslation('');
                          }
                        }}
                      >
                        取消修改
                      </button>
                    </>
                  ) : (
                    <span>添加 / 更新后，自动保存到草稿</span>
                  )}
                </div>
                <div className="translation-section">
                  <div className="translation-card">
                    <div className="translation-heading">
                      <span className="translate-icon">
                        <Languages size={16} />
                      </span>
                      <strong>用中文想，用英文标注。</strong>
                    </div>
                    <textarea
                      aria-label="中文翻译输入"
                      placeholder="输入中文，例如：夹起红色积木"
                      rows={3}
                      value={zh}
                      onChange={(e) => setZh(e.target.value)}
                    />
                    <div className="translate-controls">
                      <span className={translator.state === 'ready' ? 'model-ready' : ''}>
                        <span />
                        {translator.state === 'ready'
                          ? '离线模型已就绪'
                          : translator.state === 'downloading'
                            ? '模型下载中…'
                            : '首次需下载模型'}
                      </span>
                      {translator.state === 'ready' ? (
                        <button
                          className="translate-button"
                          disabled={!zh.trim() || translating}
                          onClick={translate}
                        >
                          {translating ? (
                            <Loader2 size={13} className="spin" />
                          ) : (
                            <Sparkles size={13} />
                          )}
                          翻译
                        </button>
                      ) : (
                        <button
                          className="translate-button"
                          disabled={translator.state === 'downloading'}
                          onClick={() =>
                            api('/translation/install', { method: 'POST' })
                              .then(setTranslator)
                              .catch((e) => setError(e.message))
                          }
                        >
                          免费安装
                        </button>
                      )}
                    </div>
                    {translator.state === 'error' && (
                      <p className="translation-error">{translator.message}</p>
                    )}
                    {translation && (
                      <div className="translation-result">
                        <span className="translation-source">{translationEngine} · 可编辑</span>
                        <textarea
                          aria-label="英文翻译结果"
                          value={translation}
                          onChange={(e) => setTranslation(e.target.value)}
                          rows={3}
                        />
                        <button
                          onClick={() => {
                            setLabel(translation);
                            notify('已填入子任务，可编辑后保存');
                          }}
                        >
                          使用此英文 <ArrowUpRight size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    className={'btn complete-btn ' + (ann.reviewed ? 'completed' : '')}
                    disabled={!dataset}
                    onClick={() => change(ann.segments, !ann.reviewed)}
                  >
                    {ann.reviewed ? <CheckCircle2 size={16} /> : <CheckCheck size={16} />}{' '}
                    {ann.reviewed ? '已完成 · 点击撤回' : '标记 episode 完成'}
                  </button>
                </div>
              </div>
            </aside>
          </div>
        ) : view === 'overview' ? (
          <div className="overview-page">
            <div className="stat-grid">
              {[
                ['Episodes', dataset?.episodes.length || 0, '条完整演示'],
                ['Frames', dataset?.frames.toLocaleString() || 0, '帧动作与状态'],
                ['Annotated', annotated, '条含子任务标注'],
                ['Reviewed', completed, '条已检查完成'],
              ].map(([k, v, s], i) => (
                <div className={'stat-card stat-' + i} key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                  <p>{s}</p>
                </div>
              ))}
            </div>
            <div className="overview-details">
              <section>
                <h2>数据集结构</h2>
                <p>同一份 LeRobot v3 数据，同时承载动作、视频和子任务。</p>
                <div className="file-tree">
                  <span>
                    <Folder size={16} /> {dataset?.name || 'dataset'}/
                  </span>
                  <span>
                    ├── data/ <small>action、state、timestamp、subtask_index 等逐帧数据</small>
                  </span>
                  <span>
                    ├── videos/ <small>相机视频，按 metadata 偏移读取</small>
                  </span>
                  <span>└── meta/</span>
                  <span>
                    　　├── info.json <small>特征、帧率和路径模板</small>
                  </span>
                  <span>
                    　　├── subtasks.parquet <small>子任务名称与索引词表</small>
                  </span>
                  <span>
                    　　└── episodes/ <small>episode 索引与视频偏移</small>
                  </span>
                </div>
                <div className="root-path">{dataset?.root}</div>
              </section>
              <section>
                <h2>相机视角</h2>
                <div className="camera-grid">
                  {dataset?.cameras.map((c) => (
                    <button
                      key={c}
                      onClick={() => {
                        setCamera(c);
                        setView('workspace');
                      }}
                    >
                      <img
                        src={`/api/datasets/${dataset.id}/episodes/${ep}/frame?camera=${encodeURIComponent(c)}&frame=0`}
                        alt={cameraName(c)}
                        loading="lazy"
                      />
                      <span>
                        {cameraName(c)}
                        <ArrowUpRight size={13} />
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </div>
        ) : (
          <div className="labels-page">
            <div className="labels-intro">
              <div>
                <h2>保持子任务命名一致。</h2>
                <p>标签来自本机的标注历史。点击一个标签，即可用于当前片段。</p>
              </div>
              <span>{allLabels.length} 个标签</span>
            </div>
            {!allLabels.length ? (
              <div className="big-empty">
                <BookOpen size={32} />
                <h3>你的第一条标签，即将诞生。</h3>
                <p>添加子任务后，它会自动出现在这里。</p>
                <button className="btn peach" onClick={() => setView('workspace')}>
                  开始标注
                  <ArrowRight size={15} />
                </button>
              </div>
            ) : (
              <div className="label-grid">
                {allLabels.map((s) => (
                  <button
                    key={s}
                    onClick={() => {
                      setLabel(s);
                      setView('workspace');
                      notify('标签已填入片段编辑器');
                    }}
                  >
                    <span style={{ background: color(s) }} />
                    <strong>{s}</strong>
                    <ArrowUpRight size={17} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <footer className="page-footer">
          <span>
            SharingAI <i /> Human understanding. Robot learning.
          </span>
          <span>
            LOCAL FIRST <span>✳</span> MADE FOR EVERY STEP
          </span>
        </footer>
      </main>
      {toast && (
        <div className="toast">
          <Check size={16} />
          {toast}
        </div>
      )}
      {error && (
        <div className="error-toast" role="alert">
          <span>{error}</span>
          <IconButton title="关闭错误提示" onClick={() => setError('')}>
            <X size={16} />
          </IconButton>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pickingFolder) setModal(null);
          }}
        >
          <section
            className={'modal ' + (modal === 'help' ? 'help-modal' : '')}
            role="dialog"
            aria-modal="true"
            aria-label={
              modal === 'open' ? '打开数据集' : modal === 'export' ? '导出数据集' : '快捷键与说明'
            }
          >
            <div className="modal-heading">
              <h2>
                {modal === 'open'
                  ? '打开本地数据集'
                  : modal === 'export'
                    ? '把标注，带到下一步。'
                    : '顺手一点，专注一点。'}
              </h2>
              <IconButton
                title="关闭对话框"
                disabled={pickingFolder}
                onClick={() => setModal(null)}
              >
                <X size={19} />
              </IconButton>
            </div>
            {modal === 'open' ? (
              <>
                <p>
                  选择包含 <code>meta/info.json</code> 的 LeRobot v3 根目录。
                </p>
                <div className="path-input">
                  <FolderOpen size={18} />
                  <input
                    aria-label="数据集路径"
                    value={folderPath}
                    onChange={(e) => setFolderPath(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && browseFolder(folderPath)}
                  />
                  <button disabled={pickingFolder} onClick={pickFolder}>
                    {pickingFolder ? (
                      <>
                        <Loader2 size={13} className="spin" />
                        选择中…
                      </>
                    ) : (
                      '浏览文件夹…'
                    )}
                  </button>
                </div>
                <div className="folder-toolbar">
                  <button className="text-btn" onClick={() => browseFolder(folderPath)}>
                    按路径浏览
                  </button>
                  <button className="text-btn" onClick={() => browseFolder(browse?.parent || '')}>
                    <ArrowLeft size={14} />
                    上一级
                  </button>
                  <button className="text-btn" onClick={() => browseFolder('')}>
                    下载文件夹
                  </button>
                </div>
                <div className="folder-list">
                  {!browse?.children.length && (
                    <p className="folder-empty">
                      {pickingFolder
                        ? '系统选择器已打开，请选择文件夹或取消。'
                        : '此目录下没有子文件夹，可选择当前文件夹或返回上一级。'}
                    </p>
                  )}
                  {browse?.children.map((c: any) => (
                    <button key={c.path} onClick={() => browseFolder(c.path)}>
                      <Folder size={18} />
                      <span>{c.name}</span>
                      {c.dataset ? (
                        <span className="pill green">LeRobot</span>
                      ) : (
                        <ChevronRight size={15} />
                      )}
                    </button>
                  ))}
                </div>
                <button
                  className="btn dark modal-primary"
                  disabled={loadState || pickingFolder}
                  onClick={() => openDataset(folderPath)}
                >
                  {loadState ? <Loader2 className="spin" size={16} /> : <FolderOpen size={16} />}
                  打开此数据集
                  <ArrowUpRight size={16} />
                </button>
              </>
            ) : modal === 'export' ? (
              <>
                <p>导出包含原始数据、全部视频与 LeRobot 子任务标注的完整副本。</p>
                <div className="export-summary">
                  <span>
                    <HardDrive size={18} />
                    <strong>{dataset?.episodes.length}</strong> episodes
                  </span>
                  <span>
                    <Layers size={18} />
                    <strong>{totalSegments}</strong> 子任务片段
                  </span>
                  <span>
                    <CheckCircle2 size={18} />
                    <strong>{completed}</strong> 已完成
                  </span>
                </div>
                <label className="field-label" htmlFor="export-path">
                  新数据集文件夹
                </label>
                <div className="path-input">
                  <FolderOpen size={18} />
                  <input
                    id="export-path"
                    value={exportPath}
                    disabled={pickingFolder || job?.state === 'running'}
                    onChange={(e) => setExportPath(e.target.value)}
                  />
                  <button
                    disabled={pickingFolder || job?.state === 'running'}
                    onClick={pickExportFolder}
                  >
                    {pickingFolder ? '选择中…' : '选择保存位置…'}
                  </button>
                </div>
                <p>选择保存位置后，可修改上方路径末尾的新文件夹名称；目标文件夹须尚不存在。</p>
                <div className="export-note">
                  全部 episode 的子任务须覆盖每一帧；尚未完成时可继续保留本地草稿。
                  <br />
                  导出标准子任务词表和逐帧标签。首尾帧均包含在区间中，原数据集不会被覆盖。
                </div>
                {job && (
                  <div className={'export-job ' + job.state}>
                    <span>
                      {job.state === 'running' && <Loader2 size={15} className="spin" />}
                      {job.message}
                    </span>
                    <div className="job-bar">
                      <i style={{ width: `${job.progress}%` }} />
                    </div>
                    {job.destination && <code>{job.destination}</code>}
                  </div>
                )}
                <button
                  className="btn dark modal-primary"
                  disabled={pickingFolder || job?.state === 'running' || !exportPath.trim()}
                  onClick={exportData}
                >
                  {job?.state === 'running' ? '正在导出…' : '导出完整数据集'}
                  <Download size={16} />
                </button>
              </>
            ) : (
              <>
                <p>按帧确定边界，让每一段子任务准确落位。</p>
                <div className="shortcut-grid">
                  {[
                    ['Space', '播放 / 暂停'],
                    ['← / →', '前后移动一帧'],
                    ['Shift + ← / →', '前后移动 30 帧'],
                    ['I / O', '设为区间开始 / 结束'],
                    ['Backspace', '删除选中的子任务'],
                    ['⌘ / Ctrl + Z', '撤销修改'],
                    ['Shift + ⌘ / Ctrl + Z', '重做修改'],
                    ['Esc', '取消片段选择'],
                  ].map(([key, t]) => (
                    <div key={key}>
                      <kbd>{key}</kbd>
                      <span>{t}</span>
                    </div>
                  ))}
                </div>
                <div className="help-note">
                  <strong>怎样标注子任务？</strong>
                  <p>
                    每帧对应一个子任务，片段不能重叠。灰色表示尚未标注；导出前需补齐所有 episode
                    的空白。
                  </p>
                  <strong>保存在哪里？</strong>
                  <p>
                    草稿自动保存在应用的 .local/workspace.sqlite3。导出时写入新数据集的
                    meta/subtasks.parquet 和逐帧 subtask_index，供 LeRobot 读取子任务。
                  </p>
                  <strong>翻译需要联网吗？</strong>
                  <p>
                    Argos 模型首次下载需要联网，翻译在本机完成，无付费
                    API。翻译结果可以直接填入子任务名称。
                  </p>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
