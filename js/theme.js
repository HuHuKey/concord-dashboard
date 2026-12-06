// Light / Dark / System theme persistence and media-query tracking.
import { readText, writeText } from "./state.js";

const THEME_STORAGE_KEY = "concord.theme";
const themeMediaQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export function normalizeThemePref(pref) {
  return pref === "light" || pref === "dark" ? pref : "system";
}

export function resolveTheme(pref) {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return themeMediaQuery && themeMediaQuery.matches ? "dark" : "light";
}

export function applyTheme(pref) {
  const clean = normalizeThemePref(pref);
  const resolved = resolveTheme(clean);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = clean;
  document.documentElement.style.colorScheme = resolved;

  const seg = document.getElementById("theme-seg");
  if (seg) {
    seg.querySelectorAll("[data-theme-pref]").forEach((btn) => {
      const active = btn.getAttribute("data-theme-pref") === clean;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
}

export function initTheme() {
  const initial = normalizeThemePref(readText(THEME_STORAGE_KEY, "system"));
  applyTheme(initial);

  const seg = document.getElementById("theme-seg");
  if (seg) {
    seg.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-theme-pref]");
      if (!btn) return;
      const next = normalizeThemePref(btn.getAttribute("data-theme-pref"));
      writeText(THEME_STORAGE_KEY, next);
      applyTheme(next);
    });
  }

  if (themeMediaQuery) {
    const onSystemChange = () => {
      const pref = normalizeThemePref(readText(THEME_STORAGE_KEY, "system"));
      if (pref === "system") applyTheme("system");
    };
    if (typeof themeMediaQuery.addEventListener === "function") {
      themeMediaQuery.addEventListener("change", onSystemChange);
    } else if (typeof themeMediaQuery.addListener === "function") {
      themeMediaQuery.addListener(onSystemChange);
    }
  }
}
