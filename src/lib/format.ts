import type { BatchSummary, MediaOp, PresetConfig, ResizeMode } from "./types";

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  let v = Math.abs(n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const s = i === 0 ? String(v) : v.toFixed(v < 10 ? 2 : 1);
  return `${n < 0 ? "−" : ""}${s} ${UNITS[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const basename = (p: string) => p.split(/[\\/]/).pop() || p;

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : "";
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export const stem = (p: string) => basename(p).replace(/\.[^.]+$/, "");

// ---------- Result banner ----------

export interface Banner {
  tone: "success" | "warning";
  title: string;
  detail?: string;
  errors: { name: string; message: string }[];
  /** A produced file to show in Explorer. */
  reveal?: string;
}

export function batchBanner(s: BatchSummary, noun: string, showSavings = true): Banner {
  let detail: string | undefined;
  if (showSavings && s.bytesIn > 0 && s.processed > 0) {
    const pct = Math.round((Math.abs(s.bytesSaved) / s.bytesIn) * 100);
    detail =
      s.bytesSaved >= 0
        ? `Saved ${formatBytes(s.bytesSaved)} (${pct}%)`
        : `Output is ${formatBytes(-s.bytesSaved)} larger (+${pct}%)`;
  }
  return {
    tone: s.failed > 0 ? "warning" : "success",
    title:
      `Processed ${plural(s.processed, noun)} in ${formatDuration(s.elapsedMs)}` +
      (s.failed > 0 ? `, ${s.failed.toLocaleString()} failed` : ""),
    detail,
    errors: s.files
      .filter((f) => f.error)
      .map((f) => ({ name: basename(f.input), message: f.error ?? "" })),
    reveal: s.files.find((f) => f.output)?.output ?? undefined,
  };
}

// ---------- Human-readable preset descriptions ----------

function describeResize(r: ResizeMode): string | null {
  if (r.mode === "percent") return `Scale to ${r.percent}%`;
  if (r.mode === "fit") {
    if (r.maxWidth && r.maxHeight) return `Fit ${r.maxWidth}×${r.maxHeight}px`;
    if (r.maxWidth) return `Max ${r.maxWidth}px wide`;
    if (r.maxHeight) return `Max ${r.maxHeight}px tall`;
  }
  return null;
}

export function describeMediaOp(op: MediaOp): string {
  switch (op.op) {
    case "extractAudio":
      return `Extract ${op.format.toUpperCase()} audio`;
    case "compressVideo":
      return `Compress video (${op.quality})`;
    case "trim":
      return `Trim ${op.start}–${op.end}`;
  }
}

export function describeConfig(c: PresetConfig): string {
  switch (c.tool) {
    case "image": {
      const o = c.options;
      const fmt = o.format === "keep" ? "Keep format" : o.format.toUpperCase();
      const q = o.format === "png" || (o.format === "webp" && o.lossless) ? "lossless" : `quality ${o.quality}`;
      return [fmt, q, describeResize(o.resize), "strip metadata"].filter(Boolean).join(" · ");
    }
    case "rename": {
      const r = c.options;
      const parts: string[] = [];
      if (r.find) parts.push(`Replace “${r.find}”`);
      if (r.case !== "keep") parts.push(`${r.case} case`);
      if (r.prefix) parts.push(`prefix “${r.prefix}”`);
      if (r.suffix) parts.push(`suffix “${r.suffix}”`);
      if (r.numbering) parts.push(`numbered from ${r.numbering.start}`);
      return parts.join(" · ") || "No changes";
    }
    case "media":
      return describeMediaOp(c.options);
  }
}

export const TOOL_LABEL: Record<PresetConfig["tool"], string> = {
  image: "Image Studio",
  rename: "Batch Rename",
  media: "Media Lite",
};
