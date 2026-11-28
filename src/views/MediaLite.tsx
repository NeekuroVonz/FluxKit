import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, FileVideo, FolderOpen, Music, Play, RefreshCw, Scissors, Shrink } from "lucide-react";
import { useApp, useDropTarget, useTask } from "../app/state";
import { api, errorMessage, isTauri } from "../lib/api";
import { batchBanner } from "../lib/format";
import type { AudioFormat, FfmpegStatus, MediaOp, VideoQuality } from "../lib/types";
import {
  Button,
  Card,
  EmptyState,
  Field,
  FileList,
  FileListSummary,
  OutputFolder,
  PageHeader,
  ProgressBar,
  Segmented,
  Tabs,
  TextInput,
} from "../components/ui";
import { SavePresetButton } from "../components/shell";
import { useBrowse, useOutputDir } from "./common";

// Mirrors media.rs parse_timestamp: SS(.ms), MM:SS(.ms) or HH:MM:SS(.ms).
function toSeconds(ts: string): number | null {
  const parts = ts.trim().split(":");
  if (parts.length > 3 || parts.some((p) => p === "")) return null;
  let secs = 0;
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    if (!(last ? /^\d+(\.\d+)?$/ : /^\d+$/).test(parts[i])) return null;
    const v = Number(parts[i]);
    if (i > 0 && v >= 60) return null;
    secs = secs * 60 + v;
  }
  return secs;
}

const DEFAULT_FOR: Record<MediaOp["op"], MediaOp> = {
  extractAudio: { op: "extractAudio", format: "mp3" },
  compressVideo: { op: "compressVideo", quality: "balanced" },
  trim: { op: "trim", start: "00:00:00", end: "00:00:30" },
};

export function MediaLite() {
  const { buckets, setBucket, addPaths, mediaOp: op, setMediaOp, showBanner } = useApp();
  const files = buckets.media;
  const browse = useBrowse("media", ["media"]);
  const out = useOutputDir();
  const task = useTask();
  const [status, setStatus] = useState<FfmpegStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  useDropTarget("Drop audio or video files", (paths) => void addPaths("media", paths, ["media"]));

  const check = useCallback(() => {
    if (!isTauri()) {
      setStatus({ available: false, path: null });
      return;
    }
    api
      .ffmpegStatus()
      .then((s) => (setStatus(s), setStatusError(null)))
      .catch((e) => setStatusError(errorMessage(e)));
  }, []);
  useEffect(check, [check]);

  let trimError: string | null = null;
  if (op.op === "trim") {
    const s = toSeconds(op.start);
    const e = toSeconds(op.end);
    if (s == null || e == null) trimError = "Use HH:MM:SS, MM:SS or seconds, like 01:30 or 90.";
    else if (e <= s) trimError = "End must be after start.";
  }

  const ready = status?.available === true;
  const run = async () => {
    const s = await task.run((p) => api.runMedia(files.map((f) => f.path), op, out.dir, p));
    if (s) showBanner(batchBanner(s, "file", op.op === "compressVideo"));
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Media Lite" description="Pull audio out of videos, shrink video files or cut a clip. Powered by ffmpeg, all on this PC." />

      {status && !ready && (
        <div role="alert" className="anim-rise flex min-w-0 flex-wrap items-start gap-3 rounded-lg border border-warn/30 bg-warn-soft px-4 py-3">
          <AlertTriangle size={18} strokeWidth={1.75} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0 flex-1 text-[13px]">
            <p className="font-semibold">ffmpeg isn’t installed</p>
            <p className="mt-0.5 text-ink-2">
              Media Lite needs ffmpeg. Install it with <code className="font-mono">winget install Gyan.FFmpeg</code>, or put{" "}
              <code className="font-mono">ffmpeg.exe</code> next to FluxKit, then check again. Every other tool works without it.
            </p>
          </div>
          <Button icon={RefreshCw} onClick={check}>
            Check again
          </Button>
        </div>
      )}
      {statusError && <p role="alert" className="text-[13px] text-danger">{statusError}</p>}

      <Tabs
        label="Media operation"
        value={op.op}
        onChange={(v) => setMediaOp(DEFAULT_FOR[v])}
        tabs={[
          { value: "extractAudio", label: "Extract audio", icon: Music },
          { value: "compressVideo", label: "Compress video", icon: Shrink },
          { value: "trim", label: "Trim", icon: Scissors },
        ]}
      />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card
          title="Files"
          actions={
            <>
              <FileListSummary entries={files} />
              <Button variant="ghost" icon={FileVideo} onClick={browse.files}>
                Add files
              </Button>
              <Button variant="ghost" icon={FolderOpen} onClick={browse.folder}>
                Add folder
              </Button>
            </>
          }
        >
          {files.length ? (
            <FileList label="Media files" entries={files} onChange={(next) => setBucket("media", next)} />
          ) : (
            <EmptyState icon={FileVideo} title="No media yet" body="Drop MP4, MKV, MOV, WebM, MP3, WAV, FLAC and other audio or video files.">
              <Button variant="primary" icon={FileVideo} onClick={browse.files}>
                Choose files
              </Button>
            </EmptyState>
          )}
        </Card>

        <Card title="Settings">
          <div className="flex flex-col gap-4">
            {op.op === "extractAudio" && (
              <Field label="Audio format" hint={op.format === "mp3" ? "High-quality VBR, about 190 kbps." : "Uncompressed 16-bit; large files."}>
                {() => (
                  <Segmented<AudioFormat>
                    label="Audio format"
                    value={op.format}
                    onChange={(format) => setMediaOp({ op: "extractAudio", format })}
                    options={[
                      { value: "mp3", label: "MP3" },
                      { value: "wav", label: "WAV" },
                    ]}
                  />
                )}
              </Field>
            )}
            {op.op === "compressVideo" && (
              <Field label="Quality" hint="H.264 MP4 that plays everywhere. “Smaller” is fine for sharing in chat.">
                {() => (
                  <Segmented<VideoQuality>
                    label="Video quality"
                    value={op.quality}
                    onChange={(quality) => setMediaOp({ op: "compressVideo", quality })}
                    options={[
                      { value: "high", label: "High" },
                      { value: "balanced", label: "Balanced" },
                      { value: "small", label: "Smaller" },
                    ]}
                  />
                )}
              </Field>
            )}
            {op.op === "trim" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Start">
                    {(id) => <TextInput id={id} mono value={op.start} invalid={!!trimError} onChange={(start) => setMediaOp({ ...op, start })} />}
                  </Field>
                  <Field label="End">
                    {(id) => <TextInput id={id} mono value={op.end} invalid={!!trimError} onChange={(end) => setMediaOp({ ...op, end })} />}
                  </Field>
                </div>
                {trimError ? (
                  <p role="alert" className="-mt-2 text-[12px] text-danger">
                    {trimError}
                  </p>
                ) : (
                  <p className="-mt-2 text-[12px] text-ink-3">Instant and lossless. Cuts land on the nearest keyframe, so they can be off by a second or two.</p>
                )}
              </>
            )}

            <OutputFolder value={out.dir} onPick={out.pick} onReset={out.reset} />
            <ProgressBar running={task.running} progress={task.progress} label="Working" />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" icon={Play} className="flex-1" disabled={!ready || !files.length || !!trimError || task.running} onClick={run}>
                {files.length > 1 ? `Process ${files.length} files` : "Process file"}
              </Button>
              <SavePresetButton config={{ tool: "media", options: op }} />
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
