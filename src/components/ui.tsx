// Fluent-styled primitives shared by every view.
import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  FileImage,
  FileText,
  FileVideo,
  File as FileIcon,
  FolderOpen,
  FolderSearch,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Entry } from "../app/state";
import { basename, formatBytes } from "../lib/format";
import type { ProgressPayload } from "../lib/types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------- Buttons ----------

type Variant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-on-accent hover:bg-accent-hover border-transparent",
  secondary: "bg-card text-ink border-line hover:bg-card-hover",
  ghost: "bg-transparent text-ink border-transparent hover:bg-card-hover",
  danger: "bg-danger text-white dark:text-black border-transparent hover:opacity-90",
};

export function Button({
  variant = "secondary",
  icon: Icon,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; icon?: LucideIcon }) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        "focus-ring inline-flex h-8 shrink-0 items-center justify-center gap-2 rounded-md border px-3 text-[13px] font-medium whitespace-nowrap",
        "transition-[background-color,transform,opacity] duration-150 ease-fluent active:scale-[0.98]",
        "disabled:pointer-events-none disabled:opacity-45",
        VARIANT[variant],
        className,
      )}
    >
      {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  icon: Icon,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        "focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-2",
        "transition-[background-color,transform] duration-150 ease-fluent hover:bg-card-hover hover:text-ink active:scale-[0.96]",
        "disabled:pointer-events-none disabled:opacity-35",
        className,
      )}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

// ---------- Layout ----------

export function PageHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="font-display text-[28px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="mt-1 max-w-[68ch] text-ink-2">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("min-w-0 rounded-lg border border-line bg-card p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]", className)}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-1">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: { value: T; label: string; icon?: LucideIcon }[];
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full flex-wrap gap-x-1 border-b border-line">
      {tabs.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.value)}
            className={cx(
              "focus-ring relative inline-flex h-9 shrink-0 items-center gap-2 rounded-t-md px-3 text-[13px] whitespace-nowrap transition-colors duration-150",
              active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
            )}
          >
            {t.icon && <t.icon size={16} strokeWidth={1.75} aria-hidden />}
            {t.label}
            <span
              aria-hidden
              className={cx(
                "absolute inset-x-3 -bottom-px h-[3px] origin-center rounded-full bg-accent transition-transform duration-200 ease-fluent",
                active ? "scale-x-100" : "scale-x-0",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

// ---------- Form controls ----------

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      {children(id)}
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : (
        hint && <p className="text-[12px] text-ink-3">{hint}</p>
      )}
    </div>
  );
}

const inputCls =
  "h-8 w-full min-w-0 rounded-md border border-line bg-field px-2.5 text-[13px] text-ink placeholder:text-ink-3 " +
  "border-b-line-strong outline-none transition-colors duration-150 focus:border-b-2 focus:border-b-accent";

export function TextInput({ id, value, onChange, placeholder, mono, invalid }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string; mono?: boolean; invalid?: boolean }) {
  return (
    <input
      id={id}
      type="text"
      spellCheck={false}
      value={value}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
      className={cx(inputCls, mono && "font-mono", invalid && "border-b-2 border-b-danger")}
    />
  );
}

export function NumberInput({ id, value, onChange, min, max }: { id?: string; value: number; onChange: (v: number) => void; min?: number; max?: number }) {
  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      value={Number.isFinite(value) ? value : ""}
      min={min}
      max={max}
      onChange={(e) => {
        const n = Math.trunc(Number(e.target.value));
        if (!Number.isFinite(n)) return;
        onChange(Math.min(max ?? n, Math.max(min ?? n, n)));
      }}
      className={cx(inputCls, "tabular-nums")}
    />
  );
}

export function Select<T extends string>({ id, value, onChange, options }: { id?: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={cx(inputCls, "pr-7")}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex min-w-0 flex-wrap gap-1 rounded-md border border-line bg-field p-0.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cx(
              "focus-ring h-7 min-w-0 flex-1 rounded-[5px] px-2.5 text-[13px] whitespace-nowrap transition-colors duration-150",
              on ? "bg-card font-semibold text-ink shadow-[0_0_0_1px_var(--c-line)]" : "text-ink-2 hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="focus-ring group flex w-full items-center justify-between gap-3 rounded-md py-1 text-left"
    >
      <span className="min-w-0">
        <span className="block text-[13px] font-medium">{label}</span>
        {hint && <span className="block text-[12px] text-ink-3">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={cx(
          "relative inline-flex h-5 w-10 shrink-0 items-center rounded-full border transition-colors duration-150",
          checked ? "border-accent bg-accent" : "border-ink-2 bg-transparent",
        )}
      >
        <span
          className={cx(
            "size-3 rounded-full transition-transform duration-200 ease-fluent",
            checked ? "translate-x-[22px] bg-on-accent" : "translate-x-[4px] bg-ink-2",
          )}
        />
      </span>
    </button>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx("flex min-w-0 cursor-pointer items-center gap-2 text-[13px]", disabled && "cursor-not-allowed opacity-50")}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="focus-ring size-4 shrink-0 cursor-[inherit] rounded accent-[var(--c-accent)]"
      />
      <span className="min-w-0">{label}</span>
    </label>
  );
}

export function Slider({ id, value, onChange, min, max }: { id?: string; value: number; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <div className="flex items-center gap-3">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="focus-ring h-1 min-w-0 flex-1 cursor-pointer accent-[var(--c-accent)]"
      />
      <output htmlFor={id} className="w-9 text-right font-mono text-[13px] tabular-nums">
        {value}
      </output>
    </div>
  );
}

// ---------- Progress ----------

export function ProgressBar({ running, progress, label }: { running: boolean; progress: ProgressPayload | null; label: string }) {
  if (!running) return null;
  const total = progress?.total ?? 0;
  const done = progress?.done ?? 0;
  const value = total > 0 ? Math.min(1, (done + (progress?.fraction ?? 0)) / total) : null;
  const current = progress?.current ? basename(progress.current) : null;
  return (
    <div className="anim-fade flex min-w-0 flex-col gap-1.5" aria-live="polite">
      <div className="flex min-w-0 items-baseline justify-between gap-3 text-[12px] text-ink-2">
        <span className="truncate">
          {label}
          {current && ` · ${current}`}
        </span>
        {total > 0 && (
          <span className="shrink-0 font-mono tabular-nums">
            {done.toLocaleString()} / {total.toLocaleString()}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value == null ? undefined : Math.round(value * 100)}
        className="relative h-1 overflow-hidden rounded-full bg-line"
      >
        {value == null ? (
          <div className="absolute inset-y-0 w-2/5 animate-[indeterminate_1.2s_var(--ease-fluent)_infinite] rounded-full bg-accent" />
        ) : (
          <div
            className="h-full origin-left rounded-full bg-accent transition-transform duration-200 ease-fluent"
            style={{ transform: `scaleX(${value})` }}
          />
        )}
      </div>
    </div>
  );
}

// ---------- Empty state ----------

export function EmptyState({ icon: Icon, title, body, children }: { icon: LucideIcon; title: string; body: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line-strong px-6 py-10 text-center">
      <span className="flex size-11 items-center justify-center rounded-full bg-accent-soft text-accent">
        <Icon size={22} strokeWidth={1.75} aria-hidden />
      </span>
      <div>
        <p className="font-semibold">{title}</p>
        <p className="mx-auto mt-1 max-w-[46ch] text-[13px] text-ink-2">{body}</p>
      </div>
      {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}

// ---------- File list ----------

const KIND_ICON: Record<Entry["kind"], LucideIcon> = {
  image: FileImage,
  pdf: FileText,
  media: FileVideo,
  other: FileIcon,
  root: FolderSearch,
};

export function FileList({
  entries,
  onChange,
  reorder,
  label,
}: {
  entries: Entry[];
  onChange: (next: Entry[]) => void;
  reorder?: boolean;
  label: string;
}) {
  const move = (i: number, d: -1 | 1) => {
    const next = [...entries];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <ol aria-label={label} className="flex max-h-[min(52vh,520px)] min-w-0 flex-col overflow-y-auto">
      {entries.map((e, i) => {
        const Icon = KIND_ICON[e.kind];
        return (
          <li
            key={e.path}
            className="group flex min-w-0 items-center gap-3 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-card-hover"
            onKeyDown={(ev) => {
              if (!reorder || !ev.altKey) return;
              if (ev.key === "ArrowUp" && i > 0) (ev.preventDefault(), move(i, -1));
              if (ev.key === "ArrowDown" && i < entries.length - 1) (ev.preventDefault(), move(i, 1));
            }}
          >
            {reorder && <span className="w-5 shrink-0 text-right font-mono text-[12px] text-ink-3 tabular-nums">{i + 1}</span>}
            <Icon size={18} strokeWidth={1.75} className="shrink-0 text-ink-2" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px]" title={e.path}>
                {e.name}
              </p>
            </div>
            {e.size != null && <span className="shrink-0 font-mono text-[12px] text-ink-3 tabular-nums">{formatBytes(e.size)}</span>}
            <div className="flex shrink-0 items-center">
              {reorder && (
                <>
                  <IconButton label={`Move ${e.name} up`} icon={ArrowUp} disabled={i === 0} onClick={() => move(i, -1)} />
                  <IconButton label={`Move ${e.name} down`} icon={ArrowDown} disabled={i === entries.length - 1} onClick={() => move(i, 1)} />
                </>
              )}
              <IconButton label={`Remove ${e.name}`} icon={X} onClick={() => onChange(entries.filter((_, j) => j !== i))} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function FileListSummary({ entries }: { entries: Entry[] }) {
  const total = entries.reduce((s, e) => s + (e.size ?? 0), 0);
  return (
    <span className="text-[12px] text-ink-3 tabular-nums">
      {entries.length.toLocaleString()} {entries.length === 1 ? "file" : "files"}
      {total > 0 && ` · ${formatBytes(total)}`}
    </span>
  );
}

// ---------- Output folder ----------

export function OutputFolder({ value, onPick, onReset }: { value: string | null; onPick: () => void; onReset: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] font-medium">Save to</span>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onPick}
          className="focus-ring flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-field px-2.5 text-left text-[13px] transition-colors duration-150 hover:bg-card-hover"
        >
          <FolderOpen size={16} strokeWidth={1.75} className="shrink-0 text-ink-2" aria-hidden />
          <span className={cx("truncate", !value && "text-ink-2")} title={value ?? undefined}>
            {value ?? "Same folder as each original"}
          </span>
        </button>
        {value && <IconButton label="Save next to originals instead" icon={X} onClick={onReset} />}
      </div>
    </div>
  );
}
