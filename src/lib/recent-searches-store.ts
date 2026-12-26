import { onWorkspaceData, workspaceKey } from "./workspace-owner.ts";
import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";

const MAX_RECENT = 8;

function sanitizeSearches(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const clean = entry.trim().slice(0, 100);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

export function readRecentSearches(storage = browserStorage()): string[] {
  try {
    const raw = storage.getItem(workspaceKey("searches"));
    return raw ? sanitizeSearches(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function writeRecentSearches(items: string[], storage = browserStorage()): boolean {
  try {
    storage.setItem(workspaceKey("searches"), JSON.stringify(sanitizeSearches(items)));
    return true;
  } catch {
    return false;
  }
}

type RecentSearchesState = {
  items: string[];
  record: (query: string) => void;
  remove: (query: string) => void;
  clear: () => void;
};

export const useRecentSearchesStore = create<RecentSearchesState>((set) => ({
  items: [],
  record: (query) => {
    const clean = query.trim().slice(0, 100);
    // Only record natural search terms, not raw URLs.
    if (!clean || /^https?:\/\//i.test(clean) || /(?:youtube\.com|youtu\.be)\//i.test(clean)) return;
    set(() => {
      const next = [
        clean,
        ...readRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase()),
      ].slice(0, MAX_RECENT);
      writeRecentSearches(next);
      return { items: next };
    });
  },
  remove: (query) =>
    set(() => {
      const next = readRecentSearches().filter((x) => x !== query);
      writeRecentSearches(next);
      return { items: next };
    }),
  clear: () =>
    set(() => {
      writeRecentSearches([]);
      return { items: [] };
    }),
}));

export function hydrateRecentSearches() {
  useRecentSearchesStore.setState({ items: readRecentSearches() });
}

onWorkspaceData("searches", hydrateRecentSearches);
