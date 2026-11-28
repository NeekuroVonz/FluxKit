// App chrome: navigation, result banner, toasts, drag-drop overlay, save-as-preset.
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  Files,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Inbox,
  Info,
  Monitor,
  Moon,
  Pin,
  Save,
  Sun,
  Upload,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useApp, type View } from "../app/state";
import type { ThemePref } from "../app/theme";
import { api, errorMessage, reveal } from "../lib/api";
import { describeConfig } from "../lib/format";
import type { PresetConfig } from "../lib/types";
import { Button, IconButton, cx } from "./ui";
import logo from "../assets/logo.png";

// ---------- Sidebar ----------

const NAV: { view: View; label: string; icon: LucideIcon }[] = [
  { view: "home", label: "Smart Drop", icon: Inbox },
  { view: "image", label: "Image Studio", icon: ImageIcon },
  { view: "pdf", label: "PDF Master", icon: FileText },
  { view: "batch", label: "File Batch", icon: Files },
  { view: "media", label: "Media Lite", icon: Film },
  { view: "presets", label: "Presets", icon: Bookmark },
];

const THEMES: { value: ThemePref; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "Use system theme", icon: Monitor },
  { value: "light", label: "Light theme", icon: Sun },
  { value: "dark", label: "Dark theme", icon: Moon },
];

export function Sidebar({ theme, setTheme }: { theme: ThemePref; setTheme: (t: ThemePref) => void }) {
  const { view, navigate, presets, applyPreset } = useApp();
  const pinned = presets.filter((p) => p.pinned);

  return (
    <nav aria-label="Tools" className="flex w-14 shrink-0 flex-col gap-1 px-1.5 py-3 md:w-60 md:px-2">
      <div className="mb-3 flex items-center gap-2.5 px-2 md:px-3">
        <img src={logo} alt="" width={24} height={24} className="size-6 shrink-0" />
        <span className="hidden font-display text-[15px] font-semibold md:inline">FluxKit</span>
      </div>

      <ul className="flex flex-col gap-0.5">
        {NAV.map(({ view: v, label, icon: Icon }) => {
          const active = v === view;
          return (
            <li key={v}>
              <button
                type="button"
                onClick={() => navigate(v)}
                aria-current={active ? "page" : undefined}
                title={label}
                className={cx(
                  "focus-ring relative flex h-9 w-full items-center justify-center gap-3 rounded-md px-0 text-[13px] transition-colors duration-150 md:justify-start md:px-3",
                  active ? "bg-card-hover font-semibold text-ink" : "text-ink-2 hover:bg-card-hover hover:text-ink",
                )}
              >
                <span
                  aria-hidden
                  className={cx(
                    "absolute top-1/2 left-0 h-4 w-[3px] -translate-y-1/2 rounded-full bg-accent transition-transform duration-200 ease-fluent",
                    active ? "scale-y-100" : "scale-y-0",
                  )}
                />
                <Icon size={18} strokeWidth={1.75} aria-hidden className={active ? "text-accent" : undefined} />
                <span className="hidden truncate md:inline">{label}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {pinned.length > 0 && (
        <div className="mt-5 hidden min-h-0 flex-1 flex-col md:flex">
          <p className="mb-1 px-3 text-[12px] font-semibold text-ink-3">Pinned presets</p>
          <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
            {pinned.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => applyPreset(p)}
                  title={describeConfig(p.config)}
                  className="focus-ring flex h-8 w-full items-center gap-2.5 rounded-md px-3 text-left text-[13px] text-ink-2 transition-colors duration-150 hover:bg-card-hover hover:text-ink"
                >
                  <Pin size={14} strokeWidth={1.75} aria-hidden className="shrink-0" />
                  <span className="truncate">{p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-auto flex flex-col gap-0.5 pt-3 md:flex-row md:px-1" role="radiogroup" aria-label="Theme">
        {THEMES.map(({ value, label, icon }) => (
          <IconButton
            key={value}
            label={label}
            icon={icon}
            role="radio"
            aria-checked={theme === value}
            onClick={() => setTheme(value)}
            className={theme === value ? "bg-card-hover text-ink" : undefined}
          />
        ))}
      </div>
    </nav>
  );
}

// ---------- Result banner ----------

export function ResultBanner() {
  const { banner, showBanner } = useApp();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [banner]);
  if (!banner) return null;

  const ok = banner.tone === "success";
  const Icon = ok ? CheckCircle2 : AlertTriangle;
  return (
    <div
      role="status"
      className={cx(
        "anim-rise flex min-w-0 flex-col gap-2 rounded-lg border px-4 py-3",
        ok ? "border-success/30 bg-success-soft" : "border-warn/30 bg-warn-soft",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <Icon size={18} strokeWidth={1.75} className={cx("shrink-0", ok ? "text-success" : "text-warn")} aria-hidden />
        <p className="min-w-0 flex-1 text-[13px] tabular-nums">
          <span className="font-semibold">{banner.title}</span>
          {banner.detail && <span> — {banner.detail}</span>}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {banner.errors.length > 0 && (
            <Button variant="ghost" icon={ChevronDown} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide errors" : `Show ${banner.errors.length === 1 ? "error" : `${banner.errors.length} errors`}`}
            </Button>
          )}
          {banner.reveal && (
            <Button variant="ghost" icon={FolderOpen} onClick={() => void reveal(banner.reveal!)}>
              Show in folder
            </Button>
          )}
          <IconButton label="Dismiss result" icon={X} onClick={() => showBanner(null)} />
        </div>
      </div>
      {open && (
        <ul className="anim-fade max-h-40 overflow-y-auto pl-7 text-[12px]">
          {banner.errors.map((e, i) => (
            <li key={i} className="py-0.5 break-words">
              <span className="font-semibold">{e.name}:</span> <span className="text-ink-2">{e.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- Toasts ----------

const TOAST_ICON = { error: XCircle, success: CheckCircle2, info: Info };

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 left-4 z-50 flex flex-col items-end gap-2 sm:left-auto">
      {toasts.map((t) => {
        const Icon = TOAST_ICON[t.tone];
        return (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            className="anim-rise pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border border-line bg-card p-3 shadow-[0_8px_24px_rgba(0,0,0,0.14)] backdrop-blur-xl"
          >
            <Icon
              size={18}
              strokeWidth={1.75}
              aria-hidden
              className={cx("mt-px shrink-0", t.tone === "error" ? "text-danger" : t.tone === "success" ? "text-success" : "text-accent")}
            />
            <p className="min-w-0 flex-1 text-[13px] break-words whitespace-pre-line">{t.message}</p>
            <IconButton label="Dismiss notification" icon={X} onClick={() => dismissToast(t.id)} className="-my-1 -mr-1 size-7" />
          </div>
        );
      })}
    </div>
  );
}

// ---------- Drag-drop overlay ----------

export function DropOverlay({ label }: { label: string }) {
  return (
    <div className="anim-fade pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-canvas/40 p-6 backdrop-blur-sm">
      <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-accent bg-layer px-10 py-8 text-center shadow-xl">
        <Upload size={28} strokeWidth={1.75} className="text-accent" aria-hidden />
        <p className="font-display text-lg font-semibold">{label}</p>
      </div>
    </div>
  );
}

// ---------- Save as preset ----------

export function SavePresetButton({ config }: { config: PresetConfig }) {
  const { notify, reloadPresets } = useApp();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api.savePreset({ id: "", name, description: describeConfig(config), config, pinned: false, builtin: false });
      await reloadPresets();
      notify("success", `Saved preset “${name.trim()}”.`);
      setEditing(false);
      setName("");
    } catch (e) {
      notify("error", errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <Button icon={Save} onClick={() => setEditing(true)}>
        Save as preset
      </Button>
    );
  }
  return (
    <form
      className="anim-fade flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        ref={input}
        aria-label="Preset name"
        placeholder="Preset name"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
        className="h-8 w-44 min-w-0 rounded-md border border-line border-b-line-strong bg-field px-2.5 text-[13px] outline-none focus:border-b-2 focus:border-b-accent"
      />
      <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
        Save
      </Button>
      <IconButton label="Cancel" icon={X} onClick={() => setEditing(false)} />
    </form>
  );
}
