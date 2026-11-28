// Typed wrappers over the Rust commands registered in src-tauri/src/lib.rs.
import { Channel, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  BatchSummary,
  ClassifiedFile,
  DeleteResult,
  DuplicateReport,
  FfmpegStatus,
  ImageOptions,
  MediaOp,
  OcrLanguage,
  OcrOutcome,
  PdfResult,
  Preset,
  ProgressPayload,
  RenamePreview,
  RenameRules,
} from "./types";

export type OnProgress = (p: ProgressPayload) => void;

export const isTauri = () => "__TAURI_INTERNALS__" in window;

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error("This action runs in the FluxKit desktop app."));
  }
  return invoke<T>(cmd, args);
}

function channel(onProgress?: OnProgress) {
  const ch = new Channel<ProgressPayload>();
  if (onProgress) ch.onmessage = onProgress;
  return ch;
}

/** Rust errors arrive as plain strings (AppError serializes to its message). */
export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

export const api = {
  classifyPaths: (paths: string[]) => call<ClassifiedFile[]>("classify_paths", { paths }),
  /** Paths FluxKit was started with (Explorer › Open with FluxKit); returned once. */
  takeLaunchPaths: () => call<string[]>("take_launch_paths"),

  processImages: (inputs: string[], outputDir: string | null, options: ImageOptions, p?: OnProgress) =>
    call<BatchSummary>("process_images", { inputs, outputDir, options, onProgress: channel(p) }),
  ocrImages: (paths: string[], language: string | null, p?: OnProgress) =>
    call<OcrOutcome[]>("ocr_images", { paths, language, onProgress: channel(p) }),
  ocrLanguages: () => call<OcrLanguage[]>("ocr_languages"),
  saveTextFile: (path: string, contents: string) => call<void>("save_text_file", { path, contents }),

  mergePdfs: (inputs: string[], output: string, p?: OnProgress) =>
    call<PdfResult>("merge_pdfs", { inputs, output, onProgress: channel(p) }),
  splitPdf: (input: string, ranges: string | null, outputDir: string | null, p?: OnProgress) =>
    call<PdfResult>("split_pdf", { input, ranges, outputDir, onProgress: channel(p) }),
  imagesToPdf: (inputs: string[], output: string, p?: OnProgress) =>
    call<PdfResult>("images_to_pdf", { inputs, output, onProgress: channel(p) }),

  previewRename: (paths: string[], rules: RenameRules) =>
    call<RenamePreview[]>("preview_rename", { paths, rules }),
  applyRename: (paths: string[], rules: RenameRules) =>
    call<RenamePreview[]>("apply_rename", { paths, rules }),
  scanDuplicates: (roots: string[], minSize: number | null, p?: OnProgress) =>
    call<DuplicateReport>("scan_duplicates", { roots, minSize, onProgress: channel(p) }),
  deleteDuplicates: (paths: string[]) => call<DeleteResult>("delete_duplicates", { paths }),

  ffmpegStatus: () => call<FfmpegStatus>("ffmpeg_status"),
  runMedia: (inputs: string[], op: MediaOp, outputDir: string | null, p?: OnProgress) =>
    call<BatchSummary>("run_media", { inputs, op, outputDir, onProgress: channel(p) }),

  listPresets: () => call<Preset[]>("list_presets"),
  savePreset: (preset: Preset) => call<Preset>("save_preset", { preset }),
  deletePreset: (id: string) => call<void>("delete_preset", { id }),
  setPresetPinned: (id: string, pinned: boolean) => call<Preset>("set_preset_pinned", { id, pinned }),
  exportPresets: (path: string) => call<number>("export_presets", { path }),
  importPresets: (path: string) => call<number>("import_presets", { path }),
};

// ---------- Dialogs (the only way paths enter the app besides drag-drop) ----------

export const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"];
export const MEDIA_EXTS = ["mp4", "mkv", "mov", "avi", "webm", "m4v", "mp3", "wav", "flac", "aac", "m4a", "ogg"];

function guard() {
  if (!isTauri()) throw new Error("File dialogs open in the FluxKit desktop app.");
}

export async function pickFiles(filter?: { name: string; extensions: string[] }): Promise<string[]> {
  guard();
  const picked = await open({ multiple: true, directory: false, filters: filter ? [filter] : undefined });
  return picked ?? [];
}

export async function pickFolders(multiple = false): Promise<string[]> {
  guard();
  const picked = await open({ multiple, directory: true });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

export async function pickSavePath(defaultPath: string, filter: { name: string; extensions: string[] }) {
  guard();
  return save({ defaultPath, filters: [filter] });
}

export async function reveal(path: string) {
  if (isTauri()) await revealItemInDir(path);
}
