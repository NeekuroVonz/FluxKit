import { useEffect, useState } from "react";
import { Copy, FileDown, FileImage, FolderOpen, ImageDown, Play, ScanText } from "lucide-react";
import { useApp, useDropTarget, useTab, useTask } from "../app/state";
import { api, errorMessage, isTauri, pickSavePath } from "../lib/api";
import { basename, batchBanner, dirname, joinPath, stem } from "../lib/format";
import type { ImageFormatOpt, OcrLanguage, OcrOutcome, ResizeMode } from "../lib/types";
import {
  Button,
  Card,
  EmptyState,
  Field,
  FileList,
  FileListSummary,
  NumberInput,
  OutputFolder,
  PageHeader,
  ProgressBar,
  Segmented,
  Select,
  Slider,
  Tabs,
  Toggle,
} from "../components/ui";
import { SavePresetButton } from "../components/shell";
import { useBrowse, useOutputDir } from "./common";

type Tab = "optimize" | "ocr";

export function ImageStudio() {
  const { buckets, setBucket, addPaths } = useApp();
  const [tab, setTab] = useTab<Tab>("image", "optimize");
  const files = buckets.image;
  const browse = useBrowse("image", ["image"]);

  useDropTarget("Drop images to add them", (paths) => void addPaths("image", paths, ["image"]));

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Image Studio"
        description="Compress, convert and resize images in parallel, or pull text out of them with Windows OCR. Metadata such as GPS location is always removed."
      />
      <Tabs
        label="Image tools"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "optimize", label: "Compress & convert", icon: ImageDown },
          { value: "ocr", label: "Extract text (OCR)", icon: ScanText },
        ]}
      />
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card
          title="Images"
          actions={
            <>
              <FileListSummary entries={files} />
              <Button variant="ghost" icon={FileImage} onClick={browse.files}>
                Add images
              </Button>
              <Button variant="ghost" icon={FolderOpen} onClick={browse.folder}>
                Add folder
              </Button>
            </>
          }
        >
          {files.length ? (
            <FileList label="Images to process" entries={files} onChange={(next) => setBucket("image", next)} />
          ) : (
            <EmptyState icon={FileImage} title="No images yet" body="Drop PNG, JPEG, WebP, GIF, BMP or TIFF files anywhere in the window.">
              <Button variant="primary" icon={FileImage} onClick={browse.files}>
                Choose images
              </Button>
            </EmptyState>
          )}
        </Card>
        {tab === "optimize" ? <OptimizePanel /> : <OcrPanel />}
      </div>
    </div>
  );
}

const FORMATS: { value: ImageFormatOpt; label: string }[] = [
  { value: "webp", label: "WebP" },
  { value: "jpeg", label: "JPEG" },
  { value: "png", label: "PNG" },
  { value: "keep", label: "Keep" },
];

function OptimizePanel() {
  const { buckets, imageOptions: o, setImageOptions, showBanner } = useApp();
  const files = buckets.image;
  const out = useOutputDir();
  const task = useTask();
  const set = (patch: Partial<typeof o>) => setImageOptions((prev) => ({ ...prev, ...patch }));
  const lossy = o.format === "jpeg" || (o.format === "webp" && !o.lossless) || o.format === "keep";

  const setResize = (mode: ResizeMode["mode"]) =>
    set({
      resize:
        mode === "none"
          ? { mode }
          : mode === "percent"
            ? { mode, percent: 50 }
            : { mode, maxWidth: 1920, maxHeight: 0 },
    });

  const run = async () => {
    const s = await task.run((p) => api.processImages(files.map((f) => f.path), out.dir, o, p));
    if (s) showBanner(batchBanner(s, "image"));
  };

  return (
    <Card title="Output">
      <div className="flex flex-col gap-4">
        <Field label="Format">{() => <Segmented label="Output format" value={o.format} onChange={(format) => set({ format })} options={FORMATS} />}</Field>

        {o.format === "webp" && (
          <Toggle label="Lossless" hint="Larger files, identical pixels" checked={o.lossless} onChange={(lossless) => set({ lossless })} />
        )}

        {lossy && (
          <Field label="Quality" hint={o.format === "keep" ? "Applies to JPEG and WebP files; PNG stays lossless." : "80 is a good balance for photos."}>
            {(id) => <Slider id={id} min={1} max={100} value={o.quality} onChange={(quality) => set({ quality })} />}
          </Field>
        )}
        {o.format === "png" && <p className="text-[12px] text-ink-3">PNG is lossless and gets optimized with oxipng.</p>}

        <Field label="Resize">
          {() => (
            <Segmented
              label="Resize mode"
              value={o.resize.mode}
              onChange={setResize}
              options={[
                { value: "none", label: "Original" },
                { value: "fit", label: "Max size" },
                { value: "percent", label: "Percent" },
              ]}
            />
          )}
        </Field>
        {o.resize.mode === "percent" && (
          <Field label="Scale (%)" hint="Smaller images only; never upscales.">
            {(id) => (
              <NumberInput
                id={id}
                min={1}
                max={100}
                value={o.resize.mode === "percent" ? o.resize.percent : 100}
                onChange={(percent) => set({ resize: { mode: "percent", percent } })}
              />
            )}
          </Field>
        )}
        {o.resize.mode === "fit" && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Max width" hint="0 = any">
              {(id) => (
                <NumberInput
                  id={id}
                  min={0}
                  max={20000}
                  value={o.resize.mode === "fit" ? o.resize.maxWidth : 0}
                  onChange={(maxWidth) => o.resize.mode === "fit" && set({ resize: { ...o.resize, maxWidth } })}
                />
              )}
            </Field>
            <Field label="Max height" hint="0 = any">
              {(id) => (
                <NumberInput
                  id={id}
                  min={0}
                  max={20000}
                  value={o.resize.mode === "fit" ? o.resize.maxHeight : 0}
                  onChange={(maxHeight) => o.resize.mode === "fit" && set({ resize: { ...o.resize, maxHeight } })}
                />
              )}
            </Field>
          </div>
        )}

        <OutputFolder value={out.dir} onPick={out.pick} onReset={out.reset} />
        <p className="-mt-2 text-[12px] text-ink-3">Originals are never overwritten; new files end in “-fluxkit”.</p>

        <ProgressBar running={task.running} progress={task.progress} label="Processing images" />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={Play} disabled={!files.length || task.running} onClick={run} className="flex-1">
            {files.length > 1 ? `Process ${files.length.toLocaleString()} images` : "Process image"}
          </Button>
          <SavePresetButton config={{ tool: "image", options: o }} />
        </div>
      </div>
    </Card>
  );
}

function OcrPanel() {
  const { buckets, notify } = useApp();
  const files = buckets.image;
  const task = useTask();
  const [languages, setLanguages] = useState<OcrLanguage[] | null>(null);
  const [langError, setLangError] = useState<string | null>(null);
  const [language, setLanguage] = useState("");
  const [results, setResults] = useState<OcrOutcome[]>([]);

  useEffect(() => {
    if (!isTauri()) {
      setLangError("Text recognition runs in the FluxKit desktop app on Windows.");
      return;
    }
    api
      .ocrLanguages()
      .then(setLanguages)
      .catch((e) => setLangError(errorMessage(e)));
  }, []);

  const run = async () => {
    const r = await task.run((p) => api.ocrImages(files.map((f) => f.path), language || null, p));
    if (!r) return;
    setResults(r);
    const failed = r.filter((x) => x.error).length;
    notify(failed ? "error" : "success", failed ? `Read text from ${r.length - failed} of ${r.length} images.` : `Read text from ${r.length} images.`);
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify("success", "Copied to clipboard.");
    } catch {
      notify("error", "Couldn't reach the clipboard. Select the text and press Ctrl+C.");
    }
  };

  const exportText = async (name: string, firstPath: string, text: string, ext: "txt" | "md") => {
    try {
      const target = await pickSavePath(joinPath(dirname(firstPath), `${name}.${ext}`), {
        name: ext === "md" ? "Markdown" : "Text",
        extensions: [ext],
      });
      if (!target) return;
      await api.saveTextFile(target, text);
      notify("success", `Saved ${basename(target)}.`);
    } catch (e) {
      notify("error", errorMessage(e));
    }
  };

  const ok = results.filter((r) => !r.error);
  const asMarkdown = (rs: OcrOutcome[]) => rs.map((r) => `## ${basename(r.path)}\n\n${r.text.trim()}\n`).join("\n");

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:col-span-1">
      <Card title="Recognize text">
        <div className="flex flex-col gap-4">
          {langError ? (
            <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-[13px]">
              {langError}
            </p>
          ) : (
            <Field label="Language" hint="Add more in Windows Settings › Time & language › Language.">
              {(id) => (
                <Select
                  id={id}
                  value={language}
                  onChange={setLanguage}
                  options={[{ value: "", label: "Windows display language" }, ...(languages ?? []).map((l) => ({ value: l.tag, label: l.name }))]}
                />
              )}
            </Field>
          )}
          <ProgressBar running={task.running} progress={task.progress} label="Reading text" />
          <Button variant="primary" icon={ScanText} disabled={!files.length || task.running || !!langError} onClick={run}>
            {files.length > 1 ? `Read text from ${files.length} images` : "Read text"}
          </Button>
        </div>
      </Card>

      {results.length > 0 && (
        <Card
          title="Results"
          actions={
            ok.length > 1 && (
              <>
                <Button variant="ghost" icon={Copy} onClick={() => copy(ok.map((r) => r.text.trim()).join("\n\n"))}>
                  Copy all
                </Button>
                <Button variant="ghost" icon={FileDown} onClick={() => exportText("OCR results", ok[0].path, asMarkdown(ok), "md")}>
                  Export all
                </Button>
              </>
            )
          }
        >
          <ul className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto">
            {results.map((r) => (
              <li key={r.path} className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <p className="truncate text-[13px] font-semibold" title={r.path}>
                    {basename(r.path)}
                  </p>
                  {!r.error && (
                    <div className="flex shrink-0">
                      <Button variant="ghost" className="px-2" onClick={() => copy(r.text)} aria-label={`Copy text from ${basename(r.path)}`}>
                        Copy
                      </Button>
                      <Button variant="ghost" className="px-2" onClick={() => exportText(stem(r.path), r.path, r.text, "txt")}>
                        .txt
                      </Button>
                      <Button variant="ghost" className="px-2" onClick={() => exportText(stem(r.path), r.path, asMarkdown([r]), "md")}>
                        .md
                      </Button>
                    </div>
                  )}
                </div>
                {r.error ? (
                  <p className="rounded-md bg-danger-soft px-3 py-2 text-[12px] break-words">{r.error}</p>
                ) : (
                  <textarea
                    readOnly
                    aria-label={`Text from ${basename(r.path)}`}
                    value={r.text || "(No text found)"}
                    rows={Math.min(10, Math.max(3, r.text.split("\n").length))}
                    className="w-full resize-y rounded-md border border-line bg-field p-2.5 font-mono text-[12px] leading-relaxed outline-none focus:border-accent"
                  />
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
