import {
  Combine,
  Copy,
  FileImage,
  FileText,
  FileVideo,
  File as FileIcon,
  FolderOpen,
  ImageDown,
  Inbox,
  Pin,
  Scissors,
  ScanText,
  TextCursorInput,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useApp, useDropTarget, type Entry } from "../app/state";
import { describeConfig, formatBytes, plural } from "../lib/format";
import type { FileKind } from "../lib/types";
import { Button, Card, PageHeader } from "../components/ui";
import { useBrowse } from "./common";

const GROUPS: { kind: FileKind; label: string; noun: string; icon: LucideIcon }[] = [
  { kind: "image", label: "Images", noun: "image", icon: FileImage },
  { kind: "pdf", label: "PDF documents", noun: "PDF", icon: FileText },
  { kind: "media", label: "Audio & video", noun: "media file", icon: FileVideo },
  { kind: "other", label: "Other files", noun: "file", icon: FileIcon },
];

export function SmartDrop() {
  const { buckets, setBucket, addPaths, navigate } = useApp();
  const files = buckets.drop;
  const browse = useBrowse("drop", "any");

  useDropTarget("Drop to sort and summarize", (paths) => {
    setBucket("drop", []);
    void addPaths("drop", paths, "any");
  });

  const byKind = (k: FileKind) => files.filter((f) => f.kind === k);
  const send = (bucket: Parameters<typeof setBucket>[0], list: Entry[], view: Parameters<typeof navigate>[0], tab?: string) => {
    setBucket(bucket, list);
    navigate(view, tab);
  };

  if (files.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Smart Drop"
          description="Drop files or folders anywhere in this window. FluxKit sorts them by type and offers the right tools."
        />
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-5 rounded-xl border-2 border-dashed border-line-strong bg-card/60 px-6 py-12 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <Inbox size={28} strokeWidth={1.75} aria-hidden />
          </span>
          <div>
            <p className="font-display text-xl font-semibold tracking-[-0.01em]">Drop files or folders here</p>
            <p className="mx-auto mt-1.5 max-w-[52ch] text-ink-2">
              Images, PDFs, audio and video. Everything runs on this PC — nothing is uploaded.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" icon={FileIcon} onClick={browse.files}>
              Choose files
            </Button>
            <Button icon={FolderOpen} onClick={browse.folder}>
              Choose a folder
            </Button>
          </div>
        </div>
        <PinnedRow files={[]} />
      </div>
    );
  }

  const total = files.reduce((s, f) => s + (f.size ?? 0), 0);
  const images = byKind("image");
  const pdfs = byKind("pdf");
  const media = byKind("media");

  const actions: Record<FileKind, ReactNode> = {
    image: (
      <>
        <Button variant="primary" icon={ImageDown} onClick={() => send("image", images, "image", "optimize")}>
          Compress or convert
        </Button>
        <Button icon={ScanText} onClick={() => send("image", images, "image", "ocr")}>
          Extract text
        </Button>
        <Button icon={Combine} onClick={() => send("pdfImages", images, "pdf", "images")}>
          Combine into PDF
        </Button>
      </>
    ),
    pdf: (
      <>
        {pdfs.length > 1 && (
          <Button variant="primary" icon={Combine} onClick={() => send("pdfMerge", pdfs, "pdf", "merge")}>
            Merge {pdfs.length} PDFs
          </Button>
        )}
        <Button
          variant={pdfs.length > 1 ? "secondary" : "primary"}
          icon={Scissors}
          onClick={() => send("pdfSplit", pdfs.slice(0, 1), "pdf", "split")}
        >
          {pdfs.length > 1 ? "Split the first PDF" : "Split PDF"}
        </Button>
      </>
    ),
    media: (
      <Button variant="primary" icon={FileVideo} onClick={() => send("media", media, "media")}>
        Open in Media Lite
      </Button>
    ),
    other: <p className="text-[13px] text-ink-2">Rename them or check them for duplicates below.</p>,
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Smart Drop"
        description={`${plural(files.length, "file")} · ${formatBytes(total)}. Pick what to do with each group.`}
        actions={
          <>
            <Button icon={FileIcon} onClick={browse.files}>
              Add files
            </Button>
            <Button variant="ghost" icon={Trash2} onClick={() => setBucket("drop", [])}>
              Clear
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2">
        {GROUPS.map(({ kind, label, noun, icon: Icon }, i) => {
          const list = byKind(kind);
          if (list.length === 0) return null;
          const size = list.reduce((s, f) => s + (f.size ?? 0), 0);
          return (
            <section
              key={kind}
              style={{ animationDelay: `${i * 50}ms` }}
              className="anim-rise flex min-w-0 flex-col gap-4 rounded-lg border border-line bg-card p-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                  <Icon size={20} strokeWidth={1.75} aria-hidden />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold">{label}</h2>
                  <p className="text-[13px] text-ink-2 tabular-nums">
                    {plural(list.length, noun)} · {formatBytes(size)}
                  </p>
                </div>
              </div>
              <div className="mt-auto flex flex-wrap gap-2">{actions[kind]}</div>
            </section>
          );
        })}
      </div>

      <Card title="All files">
        <div className="flex flex-wrap gap-2">
          <Button icon={TextCursorInput} onClick={() => send("rename", files, "batch", "rename")}>
            Rename {plural(files.length, "file")}
          </Button>
          <Button icon={Copy} onClick={() => send("dupes", files, "batch", "duplicates")}>
            Find duplicates
          </Button>
        </div>
      </Card>

      <PinnedRow files={files} />
    </div>
  );
}

function PinnedRow({ files: list }: { files: Entry[] }) {
  const { presets, applyPreset } = useApp();
  const relevant = presets.filter((p) => {
    if (!p.pinned) return false;
    if (list.length === 0) return true;
    if (p.config.tool === "image") return list.some((f) => f.kind === "image");
    if (p.config.tool === "media") return list.some((f) => f.kind === "media");
    return true;
  });
  if (relevant.length === 0) return null;
  return (
    <section aria-labelledby="pinned-h" className="flex flex-col gap-2">
      <h2 id="pinned-h" className="text-[13px] font-semibold text-ink-2">
        {list.length ? "Run a pinned preset on these files" : "Pinned presets"}
      </h2>
      <div className="flex flex-wrap gap-2">
        {relevant.map((p) => (
          <button
            key={p.id}
            type="button"
            title={describeConfig(p.config)}
            onClick={() => applyPreset(p, list.length ? list : undefined)}
            className="focus-ring inline-flex h-8 max-w-full items-center gap-2 rounded-full border border-line bg-card px-3 text-[13px] transition-[background-color,transform] duration-150 ease-fluent hover:bg-card-hover active:scale-[0.98]"
          >
            <Pin size={14} strokeWidth={1.75} className="shrink-0 text-accent" aria-hidden />
            <span className="truncate">{p.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
