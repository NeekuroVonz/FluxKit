import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AppProvider, useApp, type View } from "./app/state";
import { useTheme } from "./app/theme";
import { api, errorMessage, isTauri } from "./lib/api";
import { DropOverlay, ResultBanner, Sidebar, Toasts } from "./components/shell";
import { SmartDrop } from "./views/SmartDrop";
import { ImageStudio } from "./views/ImageStudio";
import { PdfMaster } from "./views/PdfMaster";
import { FileBatch } from "./views/FileBatch";
import { MediaLite } from "./views/MediaLite";
import { Presets } from "./views/Presets";

const VIEWS: Record<View, () => React.JSX.Element> = {
  home: SmartDrop,
  image: ImageStudio,
  pdf: PdfMaster,
  batch: FileBatch,
  media: MediaLite,
  presets: Presets,
};

function Shell() {
  const { view, dropTarget, notify, navigate, setBucket, addPaths } = useApp();
  const [theme, setTheme] = useTheme();
  const [dragLabel, setDragLabel] = useState<string | null>(null);
  const Current = VIEWS[view];

  // Native drag-drop (dragDropEnabled) gives real file paths; route them to the active view.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") {
          setDragLabel(dropTarget.current?.label ?? "Drop files here");
        } else if (payload.type === "leave") {
          setDragLabel(null);
        } else {
          setDragLabel(null);
          if (payload.paths.length === 0) return;
          if (dropTarget.current) dropTarget.current.onDrop(payload.paths);
          else notify("info", "Open a tool to drop files into it.");
        }
      })
      .then((fn) => (disposed ? fn() : (unlisten = fn)));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [dropTarget, notify]);

  // Explorer › "Open with FluxKit": paths from this launch, then from later launches
  // (forwarded by the single-instance plugin). They land in Smart Drop.
  useEffect(() => {
    if (!isTauri()) return;
    const open = (paths: string[]) => {
      if (paths.length === 0) return;
      navigate("home");
      setBucket("drop", []);
      void addPaths("drop", paths, "any");
    };
    api
      .takeLaunchPaths()
      .then(open)
      .catch((e) => notify("error", errorMessage(e)));
    const unlisten = listen<string[]>("open-paths", (e) => open(e.payload));
    return () => void unlisten.then((fn) => fn());
  }, [navigate, setBucket, addPaths, notify]);

  return (
    <div className="flex h-full min-w-0">
      <Sidebar theme={theme} setTheme={setTheme} />
      <main className="min-w-0 flex-1 overflow-y-auto rounded-tl-lg border-t border-l border-line bg-layer">
        <div className="mx-auto flex max-w-[1400px] min-w-0 flex-col gap-4 px-4 py-6 sm:px-8 sm:py-8">
          <ResultBanner />
          <div key={view} className="anim-fade min-w-0">
            <Current />
          </div>
        </div>
      </main>
      {dragLabel && <DropOverlay label={dragLabel} />}
      <Toasts />
    </div>
  );
}

export default function App() {
  useEffect(() => {
    // Windows 11 + Tauri: the native window is Mica, so surfaces become translucent layers.
    if (isTauri() && /Windows/.test(navigator.userAgent)) document.documentElement.classList.add("mica");
  }, []);
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
