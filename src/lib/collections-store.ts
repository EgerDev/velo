import { onWorkspaceData, workspaceKey } from "./workspace-owner.ts";
import { create } from "zustand";
import { browserStorage } from "./browser-storage.ts";

export type SavedVideoEntry = {
  id: string;
  title: string;
  author: string;
  thumbnail: string;
  duration: number | null;
  url: string;
  savedAt: number;
};

export type VideoCollection = {
  id: string;
  name: string;
  items: SavedVideoEntry[];
  createdAt: number;
};

const FAVORITES_ID = "favorites";
export const MAX_COLLECTIONS = 30;
export const MAX_ITEMS_PER_COLLECTION = 200;

export function defaultCollections(): VideoCollection[] {
  return [{ id: FAVORITES_ID, name: "Favorites", items: [], createdAt: 0 }];
}

function sanitizeVideo(raw: unknown): SavedVideoEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id.trim() || typeof o.url !== "string") return null;
  return {
    id: o.id.trim(),
    title: typeof o.title === "string" && o.title.trim() ? o.title.trim().slice(0, 180) : o.id.trim(),
    author: typeof o.author === "string" ? o.author.trim().slice(0, 100) : "",
    thumbnail: typeof o.thumbnail === "string" ? o.thumbnail : `https://i.ytimg.com/vi/${o.id.trim()}/hqdefault.jpg`,
    duration: typeof o.duration === "number" && Number.isFinite(o.duration) ? Math.max(0, Math.floor(o.duration)) : null,
    url: o.url,
    savedAt: typeof o.savedAt === "number" && Number.isFinite(o.savedAt) ? o.savedAt : Date.now(),
  };
}

export function sanitizeCollections(raw: unknown): VideoCollection[] {
  if (!Array.isArray(raw)) return defaultCollections();
  const list: VideoCollection[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id.trim() || seenIds.has(o.id)) continue;
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 50) : "Collection";
    seenIds.add(o.id);
    const seenVideos = new Set<string>();
    const items: SavedVideoEntry[] = [];
    if (Array.isArray(o.items)) {
      for (const v of o.items) {
        const clean = sanitizeVideo(v);
        if (!clean || seenVideos.has(clean.id)) continue;
        seenVideos.add(clean.id);
        items.push(clean);
        if (items.length >= MAX_ITEMS_PER_COLLECTION) break;
      }
    }
    list.push({
      id: o.id,
      name,
      items,
      createdAt: typeof o.createdAt === "number" && Number.isFinite(o.createdAt) ? o.createdAt : Date.now(),
    });
    if (list.length >= MAX_COLLECTIONS) break;
  }
  if (!seenIds.has(FAVORITES_ID)) {
    list.unshift({ id: FAVORITES_ID, name: "Favorites", items: [], createdAt: 0 });
  }
  return list.slice(0, MAX_COLLECTIONS);
}

export function readCollections(storage = browserStorage()): VideoCollection[] {
  try {
    const raw = storage.getItem(workspaceKey("collections"));
    return raw ? sanitizeCollections(JSON.parse(raw)) : defaultCollections();
  } catch {
    return defaultCollections();
  }
}

export function writeCollections(collections: VideoCollection[], storage = browserStorage()): boolean {
  try {
    storage.setItem(workspaceKey("collections"), JSON.stringify(collections));
    return true;
  } catch {
    return false;
  }
}

type CollectionsState = {
  collections: VideoCollection[];
  createCollection: (name: string) => VideoCollection | null;
  deleteCollection: (id: string) => boolean;
  toggleVideoInCollection: (
    collectionId: string, video: Omit<SavedVideoEntry, "savedAt">, desired?: boolean,
  ) => boolean | null;
  toggleFavorite: (video: Omit<SavedVideoEntry, "savedAt">, desired?: boolean) => boolean | null;
  removeVideoFromCollection: (collectionId: string, videoId: string) => boolean;
  isFavorite: (videoId: string) => boolean;
  replaceAll: (collections: VideoCollection[]) => void;
};

export const useCollectionsStore = create<CollectionsState>((set, get) => ({
  collections: readCollections(),
  createCollection: (name) => {
    const clean = name.trim().slice(0, 50);
    const current = readCollections();
    if (!clean || current.length >= MAX_COLLECTIONS) return null;
    const created: VideoCollection = {
      id: `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      items: [],
      createdAt: Date.now(),
    };
    const next = [...current, created];
    if (!writeCollections(next)) return null;
    set({ collections: next });
    return created;
  },
  deleteCollection: (id) => {
    if (id === FAVORITES_ID) return false;
    const next = readCollections().filter((c) => c.id !== id);
    if (!writeCollections(next)) return false;
    set({ collections: next });
    return true;
  },
  toggleVideoInCollection: (collectionId, video, desired) => {
    // Take the action from the displayed state, then apply it to the latest
    // stored list. Another tab may have already done exactly what we want.
    const displayed = get().collections.find((c) => c.id === collectionId);
    const save = desired ?? !displayed?.items.some((v) => v.id === video.id);
    if (!save) return get().removeVideoFromCollection(collectionId, video.id) ? false : null;
    const current = readCollections();
    const target = current.find((c) => c.id === collectionId);
    if (!target) return null;
    if (target.items.some((v) => v.id === video.id)) {
      set({ collections: current });
      return true;
    }
    if (target.items.length >= MAX_ITEMS_PER_COLLECTION) return null;
    const items = [{ ...video, savedAt: Date.now() }, ...target.items];
    const next = current.map((c) => c === target ? { ...c, items } : c);
    if (!writeCollections(next)) return null;
    set({ collections: next });
    return true;
  },
  toggleFavorite: (video, desired) => get().toggleVideoInCollection(FAVORITES_ID, video, desired),
  removeVideoFromCollection: (collectionId, videoId) => {
    const current = readCollections();
    const target = current.find((c) => c.id === collectionId);
    if (!target) return false;
    const items = target.items.filter((v) => v.id !== videoId);
    const next = current.map((c) => c === target ? { ...c, items } : c);
    if (items.length !== target.items.length && !writeCollections(next)) return false;
    set({ collections: next });
    return true;
  },
  isFavorite: (videoId) => {
    const fav = get().collections.find((c) => c.id === FAVORITES_ID);
    return Boolean(fav?.items.some((v) => v.id === videoId));
  },
  replaceAll: (collections) =>
    set(() => {
      const next = sanitizeCollections(collections);
      return writeCollections(next) ? { collections: next } : {};
    }),
}));

onWorkspaceData("collections", () => useCollectionsStore.setState({ collections: readCollections() }));
