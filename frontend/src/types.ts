export type Seg = { id: string; start: number; end: number; label: string; zh: string };
export type Ann = { revision: number; segments: Seg[]; reviewed: boolean };
export type Episode = {
  id: number;
  length: number;
  duration: number;
  segments: number;
  reviewed: boolean;
  covered: number;
  task: string;
};
export type Dataset = {
  id: string;
  name: string;
  root: string;
  fps: number;
  frames: number;
  cameras: string[];
  defaultCamera: string;
  episodes: Episode[];
  warnings: string[];
  subtasks: string[];
  annotationFormat: 'lerobot-subtasks';
  version: string;
};
export type Detail = {
  annotation: Ann;
  timestamps: number[];
  length: number;
  videos: Record<string, { start: number; end: number; url: string }>;
};
export type View = 'workspace' | 'overview' | 'labels';
