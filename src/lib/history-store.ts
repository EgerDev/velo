import { useEffect, useState } from "react";
import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";
import { adoptWorkspace, workspaceScope } from "./workspace-owner.ts";
import type { VideoPreset } from "@/lib/youtube";
import type { ArchivePostprocessOptions } from "./archive-postprocess.ts";
import { setMediaCacheOwner } from "./media-cache-owner.ts";

export type HistoryItem = {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number | null;
  url: string;
  lastItag: number;
  lastPreset: string;
  lastExt: string;
  clip?: { start: number; end: number };
  exact?: boolean;
  audioItag?: number;
  postprocess?: ArchivePostprocessOptions;
  audioTrack?: { language: string | null; ids: Record<number, string> };
  note?: string;
  tags?: string[];
  downloadedAt: number;
};

export type HistoryShelf = {
  items: HistoryItem[];
  lastPresetId: string | null;
};

type HistoryState = {
  ownerId: string;
  shelves: Record<string, HistoryShelf>;
  items: HistoryItem[];
  lastPresetId: string | null;
  adoptOwner: (ownerId: string) => void;
  record: (item: Omit<HistoryItem, "downloadedAt">) => Promise<boolean>;
  updateMeta: (id: string, patch: { note?: string; tags?: string[] }) => Promise<boolean>;
  rememberPreset: (id: string) => void;
  remove: (id: string) => void;
  replaceItems: (items: HistoryItem[]) => void;
  clear: () => void;
};

export const HISTORY_MAX_ITEMS = 250;
const MAX_ITEMS = HISTORY_MAX_ITEMS;
const EMPTY_SHELF: HistoryShelf = { items: [], lastPresetId: null };
const OWNER_POINTER = "velo-session-owner";
const SHELF_PREFIX = "velo-history:";
const LEGACY_BLOB = "velo-history";

export function historyItemKey(item: Pick<HistoryItem, "id" | "clip">): string {
  return item.clip ? `${item.id}:${item.clip.start}-${item.clip.end}` : item.id;
}

export function accountOwnerId(userId: string | null | undefined): string {
  return userId ? `u:${userId}` : "guest";
}

export function shelfStorageKey(ownerId: string): string {
  return `${SHELF_PREFIX}${ownerId}`;
}

function parseShelf(raw: string | null): HistoryShelf {
  if (!raw) return { items: [], lastPresetId: null };
  try {
    const parsed = JSON.parse(raw) as Partial<HistoryShelf> | { state?: { items?: HistoryItem[]; lastPresetId?: string | null } };
    if (parsed && Array.isArray((parsed as HistoryShelf).items)) {
      const shelf = parsed as HistoryShelf;
      return { items: shelf.items, lastPresetId: shelf.lastPresetId ?? null };
    }
  } catch {
    /* ignore */
  }
  return { items: [], lastPresetId: null };
}

export function readPersistedShelf(ownerId: string): HistoryShelf {
  return parseShelf(browserStorage().getItem(shelfStorageKey(ownerId)));
}

/** Writers and restore take the same owner-specific lock across tabs. */
export async function withHistoryLock<T>(owner: string, operation: () => T): Promise<T> {
  if (typeof window !== "undefined" && window.navigator?.locks) {
    return window.navigator.locks.request(shelfStorageKey(owner), operation);
  }
  return operation();
}

export function writePersistedShelf(ownerId: string, shelf: HistoryShelf) {
  const store = browserStorage();
  try {
    store.setItem(shelfStorageKey(ownerId), JSON.stringify(shelf));
  } catch {
    // Leave the old shelf intact when storage is full.
    return false;
  }
  try {
    store.setItem(OWNER_POINTER, ownerId);
  } catch {
    // An optional pointer failing must never truncate the shelf.
  }
  return true;
}

function splitLegacyBlob() {
  const store = browserStorage();
  const legacy = store.getItem(LEGACY_BLOB);
  if (!legacy) return;
  try {
    const parsed = JSON.parse(legacy) as {
      state?: { items?: HistoryItem[]; lastPresetId?: string | null; shelves?: Record<string, HistoryShelf>; ownerId?: string };
      items?: HistoryItem[];
      shelves?: Record<string, HistoryShelf>;
    };
    const state = parsed.state ?? parsed;
    const shelves = "shelves" in state ? state.shelves : parsed.shelves;
    if (shelves && typeof shelves === "object") {
      for (const [id, shelf] of Object.entries(shelves)) {
        if (!store.getItem(shelfStorageKey(id)) && !writePersistedShelf(id, shelf)) return;
      }
    } else {
      const items = parsed.state?.items ?? parsed.items;
      const lastPresetId = parsed.state?.lastPresetId ?? null;
      if (Array.isArray(items) && !store.getItem(shelfStorageKey("guest"))) {
        if (!writePersistedShelf("guest", { items, lastPresetId })) return;
      }
    }
  } catch {
    /* ignore corrupt */
  }
  store.removeItem(LEGACY_BLOB);
}

splitLegacyBlob();

function writeShelf(ownerId: string, shelf: HistoryShelf): Pick<HistoryState, "ownerId" | "shelves" | "items" | "lastPresetId"> {
  return {
    ownerId,
    shelves: { [ownerId]: shelf },
    items: shelf.items,
    lastPresetId: shelf.lastPresetId,
  };
}

export const useHistoryStore = create<HistoryState>((set, get) => {
  function mutate(change: (current: HistoryShelf) => HistoryShelf | null) {
    const { ownerId } = get();
    const session = workspaceScope();
    return withHistoryLock(ownerId, () => {
      if (get().ownerId !== ownerId || session !== workspaceScope()) return false;
      const store = browserStorage();
      const name = shelfStorageKey(ownerId);
      // In browsers without Web Locks, retry if the shelf changed while
      // applying the patch. localStorage alone cannot guarantee atomic CAS.
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = store.getItem(name);
        const shelf = change(parseShelf(before));
        if (!shelf) return false;
        if (store.getItem(name) !== before) continue;
        if (!writePersistedShelf(ownerId, shelf)) return false;
        set(writeShelf(ownerId, shelf));
        return true;
      }
      return false;
    }).catch(() => false);
  }

  return {
    ownerId: "guest",
    shelves: { guest: { ...EMPTY_SHELF } },
    items: [],
    lastPresetId: null,
    // Hydration, including storage events, must never persist the imported state.
    adoptOwner: (ownerId) => {
      const id = ownerId || "guest";
      set(writeShelf(id, readPersistedShelf(id)));
    },
    record: (item) =>
      mutate((current) => {
        const key = historyItemKey(item);
        const existing = current.items.find((e) => historyItemKey(e) === key);
        const next: HistoryItem = {
          ...item,
          note: item.note ?? existing?.note,
          tags: item.tags ?? existing?.tags,
          downloadedAt: Date.now(),
        };
        const rest = current.items.filter((e) => historyItemKey(e) !== key);
        return {
          items: [next, ...rest].slice(0, MAX_ITEMS),
          lastPresetId: current.lastPresetId,
        };
      }),
    updateMeta: (id, patch) =>
      mutate((current) => {
        if (!current.items.some((item) => historyItemKey(item) === id)) return null;
        const cleanNote = patch.note !== undefined ? patch.note.trim().slice(0, 280) : undefined;
        const cleanTags = patch.tags !== undefined
          ? [...new Set(patch.tags.map((t) => t.replace(/^#/, "").trim().slice(0, 24)).filter(Boolean))].slice(0, 8)
          : undefined;
        return {
          ...current,
          items: current.items.map((item) =>
            historyItemKey(item) === id
              ? {
                  ...item,
                  ...(cleanNote !== undefined ? { note: cleanNote || undefined } : {}),
                  ...(cleanTags !== undefined ? { tags: cleanTags.length ? cleanTags : undefined } : {}),
                }
              : item,
          ),
        };
      }),
    rememberPreset: (id) => mutate((current) => ({ ...current, lastPresetId: id })),
    remove: (id) => mutate((current) => ({
      ...current,
      items: current.items.filter((item) => historyItemKey(item) !== id),
    })),
    replaceItems: (items) => mutate((current) => ({ ...current, items: items.slice(0, MAX_ITEMS) })),
    clear: () => mutate(() => ({ items: [], lastPresetId: null })),
  };
});

/** Ignore storage events for other owners, even during an account switch. */
export function reconcilePersistedShelf(key: string | null) {
  const { ownerId, adoptOwner } = useHistoryStore.getState();
  if (key !== shelfStorageKey(ownerId)) return;
  adoptOwner(ownerId);
}

if (typeof window !== "undefined") {
  // Every mutation rewrites the whole per-owner shelf, so a tab holding a
  // stale in-memory copy would silently clobber what another tab recorded.
  // `storage` fires only in the tabs that did NOT write; replaying the
  // persisted shelf here keeps each tab's view (and its next write) on top of
  // the latest state — the same defense watch-store uses.
  window.addEventListener("storage", (event) => reconcilePersistedShelf(event.key));
}

export function useHistoryHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  return hydrated;
}

/** Bind Recent + media copies to this login. Memory holds only that person. */
export function isolateBrowserSession(ownerId: string) {
  adoptWorkspace(ownerId);
  useHistoryStore.getState().adoptOwner(ownerId);
  setMediaCacheOwner(ownerId);
}

export function presetSummary(preset: VideoPreset): string {
  return `${preset.title} · ${preset.codec ?? preset.ext.toUpperCase()}`;
}
