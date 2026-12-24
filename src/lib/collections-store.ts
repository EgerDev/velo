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

const STORAGE_KEY = "velo-collections:v1";
const FAVORITES_ID = "favorites";
const MAX_COLLECTIONS = 30;
const MAX_ITEMS_PER_COLLECTION = 200;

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
  return list;
}

export function readCollections(storage = browserStorage()): VideoCollection[] {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    return raw ? sanitizeCollections(JSON.parse(raw)) : defaultCollections();
  } catch {
    return defaultCollections();
  }
}

export function writeCollections(collections: VideoCollection[], storage = browserStorage()): boolean {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(collections));
    return true;
  } catch {
    return false;
  }
}

type CollectionsState = {
  collections: VideoCollection[];
  createCollection: (name: string) => VideoCollection | null;
  deleteCollection: (id: string) => void;
  toggleVideoInCollection: (collectionId: string, video: Omit<SavedVideoEntry, "savedAt">) => boolean;
  toggleFavorite: (video: Omit<SavedVideoEntry, "savedAt">) => boolean;
  removeVideoFromCollection: (collectionId: string, videoId: string) => void;
  isFavorite: (videoId: string) => boolean;
  replaceAll: (collections: VideoCollection[]) => void;
};

export const useCollectionsStore = create<CollectionsState>((set, get) => ({
  collections: readCollections(),
  createCollection: (name) => {
    const clean = name.trim().slice(0, 50);
    if (!clean) return null;
    const created: VideoCollection = {
      id: `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      items: [],
      createdAt: Date.now(),
    };
    set((state) => {
      const next = [...state.collections, created].slice(0, MAX_COLLECTIONS);
      writeCollections(next);
      return { collections: next };
    });
    return created;
  },
  deleteCollection: (id) => {
    if (id === FAVORITES_ID) return;
    set((state) => {
      const next = state.collections.filter((c) => c.id !== id);
      writeCollections(next);
      return { collections: next };
    });
  },
  toggleVideoInCollection: (collectionId, video) => {
    let added = false;
    set((state) => {
      const next = state.collections.map((c) => {
        if (c.id !== collectionId) return c;
        const exists = c.items.some((v) => v.id === video.id);
        if (exists) {
          added = false;
          return { ...c, items: c.items.filter((v) => v.id !== video.id) };
        }
        added = true;
        return {
          ...c,
          items: [{ ...video, savedAt: Date.now() }, ...c.items].slice(0, MAX_ITEMS_PER_COLLECTION),
        };
      });
      writeCollections(next);
      return { collections: next };
    });
    return added;
  },
  toggleFavorite: (video) => get().toggleVideoInCollection(FAVORITES_ID, video),
  removeVideoFromCollection: (collectionId, videoId) =>
    set((state) => {
      const next = state.collections.map((c) =>
        c.id === collectionId ? { ...c, items: c.items.filter((v) => v.id !== videoId) } : c,
      );
      writeCollections(next);
      return { collections: next };
    }),
  isFavorite: (videoId) => {
    const fav = get().collections.find((c) => c.id === FAVORITES_ID);
    return Boolean(fav?.items.some((v) => v.id === videoId));
  },
  replaceAll: (collections) =>
    set(() => {
      const next = sanitizeCollections(collections);
      writeCollections(next);
      return { collections: next };
    }),
}));
