import { useEffect } from "react";
import { usePreferencesStore, type ThemePreference } from "./preferences-store.ts";

export function resolveEffectiveTheme(pref: ThemePreference, systemPrefersDark: boolean): "dark" | "light" {
  if (pref === "light") return "light";
  if (pref === "dark" || pref === "landscape") return "dark";
  return systemPrefersDark ? "dark" : "light";
}

/** Keeps `<html data-theme="..." data-density="..." data-accent="..." data-font-scale="..." data-contrast="..." data-motion="...">` in sync with user preferences. */
export function useSyncThemeAndDensity() {
  const theme = usePreferencesStore((s) => s.theme);
  const density = usePreferencesStore((s) => s.density);
  const accentPalette = usePreferencesStore((s) => s.accentPalette);
  const fontScale = usePreferencesStore((s) => s.fontScale);
  const highContrast = usePreferencesStore((s) => s.highContrast);
  const reducedMotion = usePreferencesStore((s) => s.reducedMotion);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const root = document.documentElement;
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");

    const apply = () => {
      const effective = resolveEffectiveTheme(theme, media ? media.matches : true);
      root.dataset.theme = effective;
      root.toggleAttribute("data-landscape", theme === "landscape");
      root.style.colorScheme = effective;
      const chrome = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (chrome) chrome.content = getComputedStyle(root).getPropertyValue("--color-bg").trim();
      root.dataset.density = density;
      root.dataset.accent = accentPalette;
      root.dataset.fontScale = fontScale;
      root.dataset.contrast = highContrast ? "high" : "normal";
      root.dataset.motion = reducedMotion ? "reduced" : "normal";
    };

    apply();
    if (theme === "system" && media) {
      media.addEventListener("change", apply);
      return () => media.removeEventListener("change", apply);
    }
  }, [theme, density, accentPalette, fontScale, highContrast, reducedMotion]);
}
