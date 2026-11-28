import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Copy, FileText, FolderOpen, FolderSearch, Search, TextCursorInput, Trash2 } from "lucide-react";
import { ask } from "@tauri-apps/plugin-dialog";
import { useApp, useDropTarget, useTab, useTask, type Entry } from "../app/state";
import { api, errorMessage, isTauri, pickFolders } from "../lib/api";
import { basename, dirname, formatBytes, formatDuration, joinPath, plural } from "../lib/format";
import type { CaseMode, DuplicateReport, NumberPosition, RenamePreview } from "../lib/types";
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  FileList,
  FileListSummary,
  NumberInput,
  PageHeader,
  ProgressBar,
  Segmented,
  Select,
  Tabs,
  TextInput,
  Toggle,
  cx,
} from "../components/ui";
import { SavePresetButton } from "../components/shell";
import { useBrowse } from "./common";

type Tab = "rename" | "duplicates";

export function FileBatch() {
  const [tab, setTab] = useTab<Tab>("batch", "rename");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="File Batch"
        description="Rename hundreds of files with a live preview, or find exact duplicates by content and reclaim the space."
      />
      <Tabs
        label="Batch tools"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "rename", label: "Batch rename", icon: TextCursorInput },
          { value: "duplicates", label: "Duplicate finder", icon: Copy },
        ]}
      />
      {tab === "rename" ? <Renamer /> : <Duplicates />}
    </div>
  );
}

// ---------- Renamer ----------

const PREVIEW_LIMIT = 500;

function Renamer() {
  const { buckets, setBucket, addPaths, renameRules: r, setRenameRules, showBanner, notify } = useApp();
  const files = buckets.rename;
  const browse = useBrowse("rename", "any");
  const task = useTask();
  const [preview, setPreview] = useState<RenamePreview[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const seq = useRef(0);
  const set = (patch: Partial<typeof r>) => setRenameRules((prev) => ({ ...prev, ...patch }));

  useDropTarget("Drop files or folders to rename", (paths) => void addPaths("rename", paths, "any"));

  // Live preview, debounced; stale responses are ignored.
  useEffect(() => {
    if (!files.length || !isTauri()) {
      setPreview([]);
      setPreviewError(null);
      return;
    }
    const id = ++seq.current;
    const timer = window.setTimeout(() => {
      api
        .previewRename(files.map((f) => f.path), r)
        .then((p) => id === seq.current && (setPreview(p), setPreviewError(null)))
        .catch((e) => id === seq.current && setPreviewError(errorMessage(e)));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [files, r]);

  const changed = preview.filter((p) => p.changed).length;
  const conflicts = preview.filter((p) => p.conflict).length;
  const findError = previewError && /regex/i.test(previewError) ? previewError : null;

  const apply = async () => {
    const ok = await ask(`Rename ${plural(changed, "file")}? This can't be undone automatically.`, {
      title: "Rename files",
      kind: "warning",
      okLabel: "Rename",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    const started = performance.now();
    const plan = await task.run(() => api.applyRename(files.map((f) => f.path), r));
    if (!plan) return;
    const renamed = new Map(plan.filter((p) => p.changed).map((p) => [p.path, joinPath(dirname(p.path), p.renamed)]));
    setBucket("rename", (prev) =>
      prev.map((e) => {
        const to = renamed.get(e.path);
        return to ? { ...e, path: to, name: basename(to) } : e;
      }),
    );
    const first = renamed.values().next().value;
    showBanner({
      tone: "success",
      title: `Renamed ${plural(renamed.size, "file")} in ${formatDuration(performance.now() - started)}`,
      errors: [],
      reveal: first,
    });
    if (renamed.size === 0) notify("info", "Nothing to rename with these rules.");
  };

  return (
    <div className="grid min-w-0 gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
      <Card title="Rules">
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Find" error={findError}>
              {(id) => <TextInput id={id} mono value={r.find} onChange={(find) => set({ find })} placeholder="Text to find" invalid={!!findError} />}
            </Field>
            <Field label="Replace with">
              {(id) => <TextInput id={id} mono value={r.replace} onChange={(replace) => set({ replace })} placeholder="Nothing" />}
            </Field>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Checkbox label="Regular expression" checked={r.useRegex} onChange={(useRegex) => set({ useRegex })} />
            <Checkbox label="Match case" checked={r.caseSensitive} onChange={(caseSensitive) => set({ caseSensitive })} />
          </div>
          {r.useRegex && <p className="-mt-2 text-[12px] text-ink-3">Use $1, $2 in “Replace with” for captured groups.</p>}

          <Field label="Letter case">
            {() => (
              <Segmented<CaseMode>
                label="Letter case"
                value={r.case}
                onChange={(c) => set({ case: c })}
                options={[
                  { value: "keep", label: "Keep" },
                  { value: "lower", label: "lower" },
                  { value: "upper", label: "UPPER" },
                  { value: "title", label: "Title" },
                ]}
              />
            )}
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Prefix">{(id) => <TextInput id={id} mono value={r.prefix} onChange={(prefix) => set({ prefix })} />}</Field>
            <Field label="Suffix">{(id) => <TextInput id={id} mono value={r.suffix} onChange={(suffix) => set({ suffix })} />}</Field>
          </div>
          <p className="-mt-2 text-[12px] text-ink-3">
            Type <code className="font-mono">{"{date}"}</code> for today’s date (YYYY-MM-DD).
          </p>

          <Toggle
            label="Add numbers"
            hint="In the order files are listed"
            checked={!!r.numbering}
            onChange={(on) =>
              set({ numbering: on ? { start: 1, step: 1, padding: 3, separator: "_", position: "suffix" } : null })
            }
          />
          {r.numbering && (
            <div className="anim-fade grid grid-cols-2 gap-3">
              <Field label="Start at">
                {(id) => <NumberInput id={id} min={0} max={999999} value={r.numbering!.start} onChange={(start) => set({ numbering: { ...r.numbering!, start } })} />}
              </Field>
              <Field label="Step">
                {(id) => <NumberInput id={id} min={1} max={1000} value={r.numbering!.step} onChange={(step) => set({ numbering: { ...r.numbering!, step } })} />}
              </Field>
              <Field label="Digits" hint="3 → 001">
                {(id) => <NumberInput id={id} min={1} max={10} value={r.numbering!.padding} onChange={(padding) => set({ numbering: { ...r.numbering!, padding } })} />}
              </Field>
              <Field label="Separator">
                {(id) => <TextInput id={id} mono value={r.numbering!.separator} onChange={(separator) => set({ numbering: { ...r.numbering!, separator } })} />}
              </Field>
              <div className="col-span-2">
                <Field label="Position">
                  {() => (
                    <Segmented<NumberPosition>
                      label="Number position"
                      value={r.numbering!.position}
                      onChange={(position) => set({ numbering: { ...r.numbering!, position } })}
                      options={[
                        { value: "prefix", label: "Before name" },
                        { value: "suffix", label: "After name" },
                      ]}
                    />
                  )}
                </Field>
              </div>
            </div>
          )}
          <SavePresetButton config={{ tool: "rename", options: r }} />
        </div>
      </Card>

      <Card
        title="Preview"
        actions={
          <>
            <FileListSummary entries={files} />
            <Button variant="ghost" icon={FileText} onClick={browse.files}>
              Add files
            </Button>
            <Button variant="ghost" icon={FolderOpen} onClick={browse.folder}>
              Add folder
            </Button>
            {files.length > 0 && (
              <Button variant="ghost" icon={Trash2} onClick={() => setBucket("rename", [])}>
                Clear
              </Button>
            )}
          </>
        }
      >
        {files.length === 0 ? (
          <EmptyState icon={TextCursorInput} title="Add files to rename" body="Drop files or whole folders. Every file inside a folder is included.">
            <Button variant="primary" icon={FileText} onClick={browse.files}>
              Choose files
            </Button>
          </EmptyState>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            <p className="text-[13px] text-ink-2 tabular-nums" aria-live="polite">
              {previewError && !findError ? (
                <span className="text-danger">{previewError}</span>
              ) : (
                <>
                  {changed.toLocaleString()} of {plural(files.length, "name")} will change
                  {conflicts > 0 && <span className="font-semibold text-danger"> · {plural(conflicts, "conflict")} to fix first</span>}
                </>
              )}
            </p>
            <ul className="max-h-[min(56vh,560px)] min-w-0 overflow-y-auto rounded-md border border-line">
              {(preview.length ? preview : files.map((f) => ({ path: f.path, original: f.name, renamed: f.name, changed: false, conflict: null }))).slice(0, PREVIEW_LIMIT).map((p) => (
                <li
                  key={p.path}
                  className={cx(
                    "grid min-w-0 grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)] items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0",
                    p.conflict && "bg-danger-soft",
                  )}
                >
                  <span className="truncate text-ink-2" title={p.path}>
                    {p.original}
                  </span>
                  <ArrowRight size={14} strokeWidth={1.75} className="text-ink-3" aria-label="becomes" />
                  <span className="min-w-0">
                    <span className={cx("block truncate", p.changed ? "font-semibold" : "text-ink-3")} title={p.renamed}>
                      {p.renamed}
                    </span>
                    {p.conflict && <span className="block truncate text-[12px] text-danger">{p.conflict}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {files.length > PREVIEW_LIMIT && (
              <p className="text-[12px] text-ink-3">
                Showing the first {PREVIEW_LIMIT.toLocaleString()} of {files.length.toLocaleString()}. All files are renamed.
              </p>
            )}
            <ProgressBar running={task.running} progress={task.progress} label="Renaming" />
            <div className="flex justify-end">
              <Button variant="primary" icon={TextCursorInput} disabled={!changed || conflicts > 0 || !!previewError || task.running} onClick={apply}>
                {changed ? `Rename ${plural(changed, "file")}` : "Rename files"}
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

// ---------- Duplicates ----------

const MIN_SIZES = [
  { value: "0", label: "Any size" },
  { value: "1024", label: "Over 1 KB" },
  { value: "102400", label: "Over 100 KB" },
  { value: "1048576", label: "Over 1 MB" },
  { value: "104857600", label: "Over 100 MB" },
];
const GROUP_PAGE = 50;

function Duplicates() {
  const { buckets, setBucket, notify, showBanner } = useApp();
  const roots = buckets.dupes;
  const task = useTask();
  const [minSize, setMinSize] = useState("1024");
  const [report, setReport] = useState<DuplicateReport | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(GROUP_PAGE);

  const addRoots = (paths: string[]) =>
    setBucket("dupes", (prev) => {
      const seen = new Set(prev.map((e) => e.path));
      const added: Entry[] = paths.filter((p) => !seen.has(p)).map((p) => ({ path: p, name: basename(p), size: null, kind: "root" }));
      return [...prev, ...added];
    });

  useDropTarget("Drop folders to search for duplicates", addRoots);

  const addFolder = async () => {
    try {
      addRoots(await pickFolders(true));
    } catch (e) {
      notify("error", errorMessage(e));
    }
  };

  const scan = async () => {
    const r = await task.run((p) => api.scanDuplicates(roots.map((e) => e.path), Number(minSize) || null, p));
    if (!r) return;
    setReport(r);
    setShown(GROUP_PAGE);
    // Default: keep the first copy of each group, select the rest.
    setSelected(new Set(r.groups.flatMap((g) => g.files.slice(1))));
  };

  const sizeOf = useMemo(() => {
    const m = new Map<string, number>();
    report?.groups.forEach((g) => g.files.forEach((f) => m.set(f, g.size)));
    return m;
  }, [report]);
  const selectedBytes = [...selected].reduce((s, f) => s + (sizeOf.get(f) ?? 0), 0);

  const toggle = (path: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const remove = async () => {
    const paths = [...selected];
    const ok = await ask(`Move ${plural(paths.length, "file")} (${formatBytes(selectedBytes)}) to the Recycle Bin? You can restore them from there.`, {
      title: "Remove duplicates",
      kind: "warning",
      okLabel: "Move to Recycle Bin",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    const res = await task.run(() => api.deleteDuplicates(paths));
    if (!res) {
      notify("info", "Some files may have changed. Scan again before retrying.");
      return;
    }
    const gone = new Set(paths);
    setReport((r) => {
      if (!r) return r;
      const groups = r.groups.map((g) => ({ ...g, files: g.files.filter((f) => !gone.has(f)) })).filter((g) => g.files.length > 1);
      return { ...r, groups, reclaimableBytes: groups.reduce((s, g) => s + g.size * (g.files.length - 1), 0) };
    });
    setSelected(new Set());
    showBanner({
      tone: "success",
      title: `Moved ${plural(res.deleted, "duplicate")} to the Recycle Bin`,
      detail: `Freed ${formatBytes(res.bytesFreed)}`,
      errors: [],
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card
          title="Search in"
          actions={
            <Button variant="ghost" icon={FolderOpen} onClick={addFolder}>
              Add folder
            </Button>
          }
        >
          {roots.length ? (
            <FileList label="Folders to search" entries={roots} onChange={(next) => setBucket("dupes", next)} />
          ) : (
            <EmptyState icon={FolderSearch} title="Add folders to scan" body="FluxKit compares file contents, not names, so renamed copies are found too.">
              <Button variant="primary" icon={FolderOpen} onClick={addFolder}>
                Choose folder
              </Button>
            </EmptyState>
          )}
        </Card>
        <Card title="Scan">
          <div className="flex flex-col gap-4">
            <Field label="Ignore files" hint="Skipping tiny files makes scans faster.">
              {(id) => <Select id={id} value={minSize} onChange={setMinSize} options={MIN_SIZES} />}
            </Field>
            <ProgressBar running={task.running} progress={task.progress} label="Comparing files" />
            <Button variant="primary" icon={Search} disabled={!roots.length || task.running} onClick={scan}>
              Find duplicates
            </Button>
          </div>
        </Card>
      </div>

      {report && (
        <Card
          title={report.groups.length ? `${plural(report.groups.length, "group")} of duplicates` : "No duplicates found"}
          actions={
            <span className="text-[12px] text-ink-3 tabular-nums">
              Scanned {plural(report.filesScanned, "file")} in {formatDuration(report.elapsedMs)}
            </span>
          }
        >
          {report.groups.length === 0 ? (
            <p className="text-[13px] text-ink-2">Every file in these folders is unique.</p>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-accent-soft px-3 py-2">
                <p className="text-[13px] tabular-nums">
                  <span className="font-semibold">{formatBytes(report.reclaimableBytes)}</span> can be freed. Selected:{" "}
                  {plural(selected.size, "file")} ({formatBytes(selectedBytes)})
                </p>
                <Button variant="danger" icon={Trash2} disabled={!selected.size || task.running} onClick={remove}>
                  Move to Recycle Bin
                </Button>
              </div>
              <ul className="flex max-h-[60vh] min-w-0 flex-col gap-3 overflow-y-auto">
                {report.groups.slice(0, shown).map((g) => {
                  const kept = g.files.filter((f) => !selected.has(f)).length;
                  return (
                    <li key={g.hash} className="min-w-0 rounded-md border border-line p-3">
                      <p className="mb-2 text-[12px] text-ink-3 tabular-nums">
                        {g.files.length} copies · {formatBytes(g.size)} each ·{" "}
                        <span className="font-mono" title={g.hash}>
                          {g.hash.slice(0, 12)}
                        </span>
                      </p>
                      <ul className="flex min-w-0 flex-col gap-1.5">
                        {g.files.map((f) => {
                          const on = selected.has(f);
                          return (
                            <li key={f} className="min-w-0">
                              <Checkbox
                                checked={on}
                                // The last kept copy can't be selected: one copy always stays.
                                disabled={!on && kept === 1}
                                onChange={(v) => toggle(f, v)}
                                label={
                                  <span className="flex min-w-0 flex-col">
                                    <span className={cx("truncate", on && "text-ink-3 line-through")}>{basename(f)}</span>
                                    <span className="truncate text-[12px] text-ink-3" title={f}>
                                      {dirname(f)}
                                    </span>
                                  </span>
                                }
                              />
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  );
                })}
              </ul>
              {report.groups.length > shown && (
                <Button variant="ghost" onClick={() => setShown((s) => s + GROUP_PAGE)}>
                  Show {Math.min(GROUP_PAGE, report.groups.length - shown)} more groups
                </Button>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
