import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "../lib/api";

export type ThemePref = "system" | "light" | "dark";
const KEY = "fluxkit.theme";

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Resolves the preference onto <html data-theme> and keeps the native window (Mica tint) in sync. */
export function useTheme() {
  const [pref, setPref] = useState<ThemePref>(readPref);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = pref === "dark" || (pref === "system" && media.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      /* storage unavailable: preference lasts for this session only */
    }
    if (isTauri()) {
      getCurrentWindow()
        .setTheme(pref === "system" ? null : pref)
        .catch(() => {});
    }
    return () => media.removeEventListener("change", apply);
  }, [pref]);

  return [pref, setPref] as const;
}
