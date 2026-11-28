// Mirrors of src-tauri/src/models.rs and command result types (serde camelCase).

export type FileKind = "image" | "pdf" | "media" | "other";

export interface ClassifiedFile {
  path: string;
  name: string;
  size: number;
  kind: FileKind;
}

export interface ProgressPayload {
  done: number;
  total: number;
  current: string | null;
  /** 0..1 inside the current item (ffmpeg jobs). */
  fraction: number | null;
}

export interface FileOutcome {
  input: string;
  output: string | null;
  bytesIn: number;
  bytesOut: number;
  error: string | null;
}

export interface BatchSummary {
  processed: number;
  failed: number;
  elapsedMs: number;
  bytesIn: number;
  bytesOut: number;
  /** Negative when outputs are larger. */
  bytesSaved: number;
  files: FileOutcome[];
}

export type ImageFormatOpt = "keep" | "png" | "jpeg" | "webp";

export type ResizeMode =
  | { mode: "none" }
  | { mode: "percent"; percent: number }
  /** 0 = no limit on that axis. Never upscales. */
  | { mode: "fit"; maxWidth: number; maxHeight: number };

export interface ImageOptions {
  format: ImageFormatOpt;
  quality: number;
  lossless: boolean;
  resize: ResizeMode;
}

export type CaseMode = "keep" | "lower" | "upper" | "title";
export type NumberPosition = "prefix" | "suffix";

export interface Numbering {
  start: number;
  step: number;
  padding: number;
  separator: string;
  position: NumberPosition;
}

export interface RenameRules {
  find: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
  case: CaseMode;
  prefix: string;
  suffix: string;
  numbering: Numbering | null;
}

export interface RenamePreview {
  path: string;
  original: string;
  renamed: string;
  changed: boolean;
  conflict: string | null;
}

export interface DuplicateGroup {
  hash: string;
  size: number;
  files: string[];
}

export interface DuplicateReport {
  groups: DuplicateGroup[];
  filesScanned: number;
  reclaimableBytes: number;
  elapsedMs: number;
}

export interface DeleteResult {
  deleted: number;
  bytesFreed: number;
}

export interface PdfResult {
  outputs: string[];
  pages: number;
  elapsedMs: number;
}

export interface OcrOutcome {
  path: string;
  text: string;
  error: string | null;
}

export interface OcrLanguage {
  tag: string;
  name: string;
}

export type AudioFormat = "mp3" | "wav";
export type VideoQuality = "high" | "balanced" | "small";

export type MediaOp =
  | { op: "extractAudio"; format: AudioFormat }
  | { op: "compressVideo"; quality: VideoQuality }
  | { op: "trim"; start: string; end: string };

export interface FfmpegStatus {
  available: boolean;
  path: string | null;
}

export type PresetConfig =
  | { tool: "image"; options: ImageOptions }
  | { tool: "rename"; options: RenameRules }
  | { tool: "media"; options: MediaOp };

export interface Preset {
  id: string;
  name: string;
  description: string;
  config: PresetConfig;
  pinned: boolean;
  builtin: boolean;
}
