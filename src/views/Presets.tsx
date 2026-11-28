import { useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { Bookmark, CopyPlus, Download, Pin, Play, Trash2, Upload } from "lucide-react";
import { useApp } from "../app/state";
import { api, errorMessage, pickFiles, pickSavePath } from "../lib/api";
import { TOOL_LABEL, basename, describeConfig, plural } from "../lib/format";
import type { Preset, PresetConfig } from "../lib/types";
import { Button, EmptyState, IconButton, PageHeader, Segmented, cx } from "../components/ui";

type Filter = "all" | PresetConfig["tool"];

export function Presets() {
  const { presets, reloadPresets, applyPreset, notify } = useApp();
  const [filter, setFilter] = useState<Filter>("all");
  const shown = presets
    .filter((p) => filter === "all" || p.config.tool === filter)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));

  const guarded = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      notify("error", errorMessage(e));
    }
  };

  const togglePin = (p: Preset) =>
    guarded(async () => {
      await api.setPresetPinned(p.id, !p.pinned);
      await reloadPresets();
    });

  const duplicate = (p: Preset) =>
    guarded(async () => {
      const name = `${p.name} (copy)`.slice(0, 80);
      await api.savePreset({ ...p, id: "", name, builtin: false, pinned: false });
      await reloadPresets();
      notify("success", `Created “${name}”.`);
    });

  const remove = (p: Preset) =>
    guarded(async () => {
      const ok = await ask(`Delete the preset “${p.name}”?`, { title: "Delete preset", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" });
      if (!ok) return;
      await api.deletePreset(p.id);
      await reloadPresets();
    });

  const importFile = () =>
    guarded(async () => {
      const [file] = await pickFiles({ name: "FluxKit presets", extensions: ["json"] });
      if (!file) return;
      const added = await api.importPresets(file);
      await reloadPresets();
      notify(added ? "success" : "info", added ? `Imported ${plural(added, "preset")}.` : "No valid presets in that file.");
    });

  const exportFile = () =>
    guarded(async () => {
      const target = await pickSavePath("FluxKit presets.json", { name: "FluxKit presets", extensions: ["json"] });
      if (!target) return;
      const n = await api.exportPresets(target);
      notify("success", `Exported ${plural(n, "preset")} to ${basename(target)}.`);
    });

  const userCount = presets.filter((p) => !p.builtin).length;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Presets"
        description="Saved settings you can run in one click. Pinned presets appear in the sidebar and on Smart Drop."
        actions={
          <>
            <Button icon={Upload} onClick={importFile}>
              Import
            </Button>
            <Button icon={Download} disabled={!userCount} onClick={exportFile} title={userCount ? undefined : "Save a preset first; built-ins aren't exported"}>
              Export mine
            </Button>
          </>
        }
      />
      <div className="max-w-xl">
        <Segmented<Filter>
          label="Filter presets by tool"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "image", label: "Images" },
            { value: "rename", label: "Rename" },
            { value: "media", label: "Media" },
          ]}
        />
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={Bookmark}
          title="No presets here yet"
          body="Set up a tool the way you like it, then choose “Save as preset” to reuse those settings."
        />
      ) : (
        <ul className="grid min-w-0 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {shown.map((p, i) => (
            <li
              key={p.id}
              style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}
              className="anim-rise flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-card p-4"
            >
              <div className="flex min-w-0 items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] text-ink-3">
                    {TOOL_LABEL[p.config.tool]}
                    {p.builtin && " · Built-in"}
                  </p>
                  <h2 className="mt-0.5 text-[15px] leading-snug font-semibold break-words">{p.name}</h2>
                </div>
                <IconButton
                  label={p.pinned ? `Unpin ${p.name}` : `Pin ${p.name}`}
                  icon={Pin}
                  aria-pressed={p.pinned}
                  onClick={() => void togglePin(p)}
                  className={cx(p.pinned && "text-accent [&_svg]:fill-current")}
                />
              </div>
              <p className="font-mono text-[12px] leading-relaxed break-words text-ink-2">{describeConfig(p.config)}</p>
              {p.description && p.description !== describeConfig(p.config) && <p className="text-[13px] text-ink-2">{p.description}</p>}
              <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
                <Button variant="primary" icon={Play} onClick={() => applyPreset(p)}>
                  Use preset
                </Button>
                <Button variant="ghost" icon={CopyPlus} onClick={() => void duplicate(p)}>
                  Duplicate
                </Button>
                {!p.builtin && <IconButton label={`Delete ${p.name}`} icon={Trash2} onClick={() => void remove(p)} className="ml-auto hover:text-danger" />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
