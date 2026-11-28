// App-wide state: navigation, per-tool file lists and options, presets, toasts, result banner, drag-drop.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { api, errorMessage, isTauri, type OnProgress } from "../lib/api";
import type { Banner } from "../lib/format";
import type {
  FileKind,
  ImageOptions,
  MediaOp,
  Preset,
  ProgressPayload,
  RenameRules,
} from "../lib/types";

export type View = "home" | "image" | "pdf" | "batch" | "media" | "presets";
export type Bucket = "drop" | "image" | "pdfMerge" | "pdfSplit" | "pdfImages" | "rename" | "dupes" | "media";

/** A file (or, for duplicate scans, a dropped root whose size is unknown). */
export interface Entry {
  path: string;
  name: string;
  size: number | null;
  kind: FileKind | "root";
}

export interface Toast {
  id: number;
  tone: "error" | "success" | "info";
  message: string;
}

export interface DropTarget {
  label: string;
  onDrop: (paths: string[]) => void;
}

export const DEFAULT_IMAGE: ImageOptions = {
  format: "webp",
  quality: 80,
  lossless: false,
  resize: { mode: "none" },
};

export const DEFAULT_RENAME: RenameRules = {
  find: "",
  replace: "",
  useRegex: false,
  caseSensitive: false,
  case: "keep",
  prefix: "",
  suffix: "",
  numbering: null,
};

export const DEFAULT_MEDIA: MediaOp = { op: "extractAudio", format: "mp3" };

const EMPTY_BUCKETS: Record<Bucket, Entry[]> = {
  drop: [],
  image: [],
  pdfMerge: [],
  pdfSplit: [],
  pdfImages: [],
  rename: [],
  dupes: [],
  media: [],
};

type Updater<T> = T | ((prev: T) => T);

interface AppState {
  view: View;
  tabs: Partial<Record<View, string>>;
  navigate: (view: View, tab?: string) => void;
  setTab: (view: View, tab: string) => void;

  buckets: Record<Bucket, Entry[]>;
  setBucket: (b: Bucket, next: Updater<Entry[]>) => void;
  /** Classifies dropped/picked paths and adds those of `kinds` to the bucket. */
  addPaths: (b: Bucket, paths: string[], kinds: FileKind[] | "any", single?: boolean) => Promise<void>;

  imageOptions: ImageOptions;
  setImageOptions: (next: Updater<ImageOptions>) => void;
  renameRules: RenameRules;
  setRenameRules: (next: Updater<RenameRules>) => void;
  mediaOp: MediaOp;
  setMediaOp: (next: Updater<MediaOp>) => void;

  presets: Preset[];
  reloadPresets: () => Promise<void>;
  applyPreset: (p: Preset, files?: Entry[]) => void;

  toasts: Toast[];
  notify: (tone: Toast["tone"], message: string) => void;
  dismissToast: (id: number) => void;

  banner: Banner | null;
  showBanner: (b: Banner | null) => void;

  dropTarget: RefObject<DropTarget | null>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp outside AppProvider");
  return ctx;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>("home");
  const [tabs, setTabs] = useState<Partial<Record<View, string>>>({});
  const [buckets, setBuckets] = useState(EMPTY_BUCKETS);
  const [imageOptions, setImageOptions] = useState(DEFAULT_IMAGE);
  const [renameRules, setRenameRules] = useState(DEFAULT_RENAME);
  const [mediaOp, setMediaOp] = useState<MediaOp>(DEFAULT_MEDIA);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [banner, setBanner] = useState<Banner | null>(null);
  const dropTarget = useRef<DropTarget | null>(null);
  const toastId = useRef(0);

  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const notify = useCallback(
    (tone: Toast["tone"], message: string) => {
      const id = ++toastId.current;
      setToasts((t) => [...t.slice(-3), { id, tone, message }]);
      window.setTimeout(() => dismissToast(id), tone === "error" ? 9000 : 5000);
    },
    [dismissToast],
  );

  const navigate = useCallback((v: View, tab?: string) => {
    setView(v);
    setBanner(null); // a result belongs to the tool that produced it
    if (tab) setTabs((t) => ({ ...t, [v]: tab }));
  }, []);
  const setTab = useCallback((v: View, tab: string) => setTabs((t) => ({ ...t, [v]: tab })), []);

  const setBucket = useCallback((b: Bucket, next: Updater<Entry[]>) => {
    setBuckets((all) => ({ ...all, [b]: typeof next === "function" ? next(all[b]) : next }));
  }, []);

  const addPaths = useCallback(
    async (b: Bucket, paths: string[], kinds: FileKind[] | "any", single = false) => {
      if (paths.length === 0) return;
      try {
        const found = await api.classifyPaths(paths);
        const wanted = kinds === "any" ? found : found.filter((f) => kinds.includes(f.kind));
        const skipped = found.length - wanted.length;
        if (skipped > 0) {
          const what = kinds === "any" ? "files" : kinds.join(" or ");
          notify("info", `Skipped ${skipped.toLocaleString()} file${skipped === 1 ? "" : "s"} that aren't ${what}.`);
        }
        if (wanted.length === 0) {
          if (found.length === 0) notify("info", "Those folders contain no files.");
          return;
        }
        setBucket(b, (prev) => {
          if (single) return [wanted[0]];
          const seen = new Set(prev.map((e) => e.path));
          return [...prev, ...wanted.filter((w) => !seen.has(w.path))];
        });
      } catch (e) {
        notify("error", errorMessage(e));
      }
    },
    [notify, setBucket],
  );

  const reloadPresets = useCallback(async () => {
    if (!isTauri()) return;
    try {
      setPresets(await api.listPresets());
    } catch (e) {
      notify("error", `Couldn't load presets: ${errorMessage(e)}`);
    }
  }, [notify]);

  useEffect(() => {
    void reloadPresets();
  }, [reloadPresets]);

  const applyPreset = useCallback(
    (p: Preset, files?: Entry[]) => {
      const c = p.config;
      if (c.tool === "image") {
        setImageOptions(c.options);
        if (files) setBucket("image", files.filter((f) => f.kind === "image"));
        navigate("image", "optimize");
      } else if (c.tool === "rename") {
        setRenameRules(c.options);
        if (files) setBucket("rename", files);
        navigate("batch", "rename");
      } else {
        setMediaOp(c.options);
        if (files) setBucket("media", files.filter((f) => f.kind === "media"));
        navigate("media");
      }
      notify("success", `Applied “${p.name}”.`);
    },
    [navigate, notify, setBucket],
  );

  const value = useMemo<AppState>(
    () => ({
      view,
      tabs,
      navigate,
      setTab,
      buckets,
      setBucket,
      addPaths,
      imageOptions,
      setImageOptions,
      renameRules,
      setRenameRules,
      mediaOp,
      setMediaOp,
      presets,
      reloadPresets,
      applyPreset,
      toasts,
      notify,
      dismissToast,
      banner,
      showBanner: setBanner,
      dropTarget,
    }),
    [view, tabs, navigate, setTab, buckets, setBucket, addPaths, imageOptions, renameRules, mediaOp,
      presets, reloadPresets, applyPreset, toasts, notify, dismissToast, banner],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Registers where window drag-drop goes while the calling view is mounted. */
export function useDropTarget(label: string, onDrop: (paths: string[]) => void) {
  const { dropTarget } = useApp();
  const latest = useRef(onDrop);
  latest.current = onDrop;
  useEffect(() => {
    const target: DropTarget = { label, onDrop: (p) => latest.current(p) };
    dropTarget.current = target;
    return () => {
      if (dropTarget.current === target) dropTarget.current = null;
    };
  }, [dropTarget, label]);
}

/** Runs one backend job at a time with live progress; errors become toasts. */
export function useTask() {
  const { notify } = useApp();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProgressPayload | null>(null);

  const run = useCallback(
    async <T,>(job: (onProgress: OnProgress) => Promise<T>): Promise<T | undefined> => {
      setRunning(true);
      setProgress(null);
      try {
        return await job(setProgress);
      } catch (e) {
        notify("error", errorMessage(e));
        return undefined;
      } finally {
        setRunning(false);
        setProgress(null);
      }
    },
    [notify],
  );

  return { running, progress, run };
}

/** `const [tab, setTab] = useTab("pdf", "merge")` — tab survives navigation. */
export function useTab<T extends string>(view: View, fallback: T): [T, (t: T) => void] {
  const { tabs, setTab } = useApp();
  return [(tabs[view] as T) ?? fallback, (t: T) => setTab(view, t)];
}
