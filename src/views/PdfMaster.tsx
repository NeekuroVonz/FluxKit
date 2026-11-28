import { useState } from "react";
import { Combine, FileImage, FileText, Images, Scissors } from "lucide-react";
import { useApp, useDropTarget, useTab, useTask, type Bucket } from "../app/state";
import { api, errorMessage, pickSavePath, type OnProgress } from "../lib/api";
import { basename, dirname, formatDuration, joinPath, plural, stem } from "../lib/format";
import type { FileKind, PdfResult } from "../lib/types";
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
  Tabs,
  TextInput,
} from "../components/ui";
import { useBrowse, useOutputDir } from "./common";

type Tab = "merge" | "split" | "images";

const TAB_SOURCE: Record<Tab, { bucket: Bucket; kind: FileKind; single: boolean }> = {
  merge: { bucket: "pdfMerge", kind: "pdf", single: false },
  split: { bucket: "pdfSplit", kind: "pdf", single: true },
  images: { bucket: "pdfImages", kind: "image", single: false },
};

export function PdfMaster() {
  const { addPaths } = useApp();
  const [tab, setTab] = useTab<Tab>("pdf", "merge");
  const src = TAB_SOURCE[tab];

  useDropTarget(src.kind === "pdf" ? (src.single ? "Drop a PDF to split" : "Drop PDFs to merge") : "Drop images to combine", (paths) =>
    void addPaths(src.bucket, paths, [src.kind], src.single),
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="PDF Master" description="Merge, split and build PDFs locally. Your documents never leave this PC." />
      <Tabs
        label="PDF tools"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "merge", label: "Merge", icon: Combine },
          { value: "split", label: "Split", icon: Scissors },
          { value: "images", label: "Images to PDF", icon: Images },
        ]}
      />
      {tab === "merge" && <MergePanel />}
      {tab === "split" && <SplitPanel />}
      {tab === "images" && <ImagesPanel />}
    </div>
  );
}

/** Shared list + action layout for merge and images-to-PDF. */
function OrderedBuild({
  bucket,
  kind,
  listTitle,
  emptyTitle,
  emptyBody,
  defaultName,
  actionLabel,
  progressLabel,
  build,
  describe,
}: {
  bucket: Bucket;
  kind: FileKind;
  listTitle: string;
  emptyTitle: string;
  emptyBody: string;
  defaultName: string;
  actionLabel: (n: number) => string;
  progressLabel: string;
  build: (inputs: string[], output: string, p: OnProgress) => Promise<PdfResult>;
  describe: (r: PdfResult, n: number) => string;
}) {
  const { buckets, setBucket, showBanner, notify } = useApp();
  const files = buckets[bucket];
  const browse = useBrowse(bucket, [kind]);
  const task = useTask();
  const minFiles = kind === "pdf" ? 2 : 1;

  const run = async () => {
    let output: string | null;
    try {
      output = await pickSavePath(joinPath(dirname(files[0].path), defaultName), { name: "PDF document", extensions: ["pdf"] });
    } catch (e) {
      notify("error", errorMessage(e));
      return;
    }
    if (!output) return;
    const target = output;
    const r = await task.run((p) => build(files.map((f) => f.path), target, p));
    if (r) {
      showBanner({
        tone: "success",
        title: describe(r, files.length),
        detail: `${basename(r.outputs[0] ?? target)} in ${formatDuration(r.elapsedMs)}`,
        errors: [],
        reveal: r.outputs[0],
      });
    }
  };

  const Icon = kind === "pdf" ? FileText : FileImage;
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <Card
        title={listTitle}
        actions={
          <>
            <FileListSummary entries={files} />
            <Button variant="ghost" icon={Icon} onClick={browse.files}>
              Add files
            </Button>
          </>
        }
      >
        {files.length ? (
          <>
            <FileList label={listTitle} reorder entries={files} onChange={(next) => setBucket(bucket, next)} />
            <p className="mt-2 px-2 text-[12px] text-ink-3">Pages follow this order. Use the arrows or Alt+↑/↓ to move a file.</p>
          </>
        ) : (
          <EmptyState icon={Icon} title={emptyTitle} body={emptyBody}>
            <Button variant="primary" icon={Icon} onClick={browse.files}>
              Choose files
            </Button>
          </EmptyState>
        )}
      </Card>
      <Card title="Create">
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-ink-2">You choose where to save the new PDF. The originals stay untouched.</p>
          <ProgressBar running={task.running} progress={task.progress} label={progressLabel} />
          <Button variant="primary" icon={Combine} disabled={files.length < minFiles || task.running} onClick={run}>
            {actionLabel(files.length)}
          </Button>
          {kind === "pdf" && files.length === 1 && <p className="text-[12px] text-ink-3">Add at least one more PDF to merge.</p>}
        </div>
      </Card>
    </div>
  );
}

function MergePanel() {
  return (
    <OrderedBuild
      bucket="pdfMerge"
      kind="pdf"
      listTitle="PDFs to merge"
      emptyTitle="Add two or more PDFs"
      emptyBody="Drop PDF files here, then put them in the order you want."
      defaultName="Merged.pdf"
      actionLabel={(n) => (n > 1 ? `Merge ${n} PDFs` : "Merge PDFs")}
      progressLabel="Merging"
      build={api.mergePdfs}
      describe={(r, n) => `Merged ${plural(n, "PDF")} into ${plural(r.pages, "page")}`}
    />
  );
}

function ImagesPanel() {
  return (
    <OrderedBuild
      bucket="pdfImages"
      kind="image"
      listTitle="Images, one per page"
      emptyTitle="Add images"
      emptyBody="Each image becomes one page at its own size. JPEG photos are embedded without re-compressing."
      defaultName="Images.pdf"
      actionLabel={(n) => (n > 0 ? `Create PDF from ${plural(n, "image")}` : "Create PDF")}
      progressLabel="Building PDF"
      build={api.imagesToPdf}
      describe={(r) => `Created a ${r.pages.toLocaleString()}-page PDF`}
    />
  );
}

const RANGES_RE = /^\s*(\d+\s*(-\s*\d*)?\s*)(,\s*\d+\s*(-\s*\d*)?\s*)*$/;

function SplitPanel() {
  const { buckets, setBucket, showBanner } = useApp();
  const file = buckets.pdfSplit[0];
  const browse = useBrowse("pdfSplit", ["pdf"], true);
  const out = useOutputDir();
  const task = useTask();
  const [ranges, setRanges] = useState("");
  const rangesInvalid = ranges.trim() !== "" && !RANGES_RE.test(ranges);

  const run = async () => {
    const r = await task.run((p) => api.splitPdf(file.path, ranges.trim() || null, out.dir, p));
    if (r) {
      showBanner({
        tone: "success",
        title: `Split ${stem(file.path)} into ${plural(r.outputs.length, "file")}`,
        detail: `in ${formatDuration(r.elapsedMs)}`,
        errors: [],
        reveal: r.outputs[0],
      });
    }
  };

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <Card
        title="PDF to split"
        actions={
          <Button variant="ghost" icon={FileText} onClick={browse.files}>
            {file ? "Choose another" : "Choose PDF"}
          </Button>
        }
      >
        {file ? (
          <FileList label="PDF to split" entries={[file]} onChange={(next) => setBucket("pdfSplit", next)} />
        ) : (
          <EmptyState icon={FileText} title="Choose one PDF" body="Drop a PDF here or choose one to split it into pages or ranges.">
            <Button variant="primary" icon={FileText} onClick={browse.files}>
              Choose PDF
            </Button>
          </EmptyState>
        )}
      </Card>
      <Card title="Split">
        <div className="flex flex-col gap-4">
          <Field
            label="Page ranges"
            hint="Leave empty for one file per page. Example: 1-3, 5, 8-"
            error={rangesInvalid ? "Use page numbers and ranges separated by commas, like 1-3, 5, 8-" : null}
          >
            {(id) => <TextInput id={id} mono value={ranges} onChange={setRanges} placeholder="Every page" invalid={rangesInvalid} />}
          </Field>
          <OutputFolder value={out.dir} onPick={out.pick} onReset={out.reset} />
          <ProgressBar running={task.running} progress={task.progress} label="Splitting" />
          <Button variant="primary" icon={Scissors} disabled={!file || rangesInvalid || task.running} onClick={run}>
            Split PDF
          </Button>
        </div>
      </Card>
    </div>
  );
}
