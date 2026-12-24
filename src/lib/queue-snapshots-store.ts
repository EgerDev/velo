import { create } from "zustand";
import type { BulkQualityPreset } from "./bulk-download";

export type QueueSnapshot = {
  id: string;
  name: string;
  createdAt: number;
  preset: BulkQualityPreset;
  videoIds: string[];
  titles: Record<string, string>;
};

const STORAGE_KEY = "velo.queue_snapshots.v1";
const MAX_SNAPSHOTS = 25;

function readSnapshots(): QueueSnapshot[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s.id === "string" && Array.isArray(s.videoIds)) : [];
  } catch {
    return [];
  }
}

function writeSnapshots(list: QueueSnapshot[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SNAPSHOTS)));
  } catch {
    // ignore quota errors
  }
}

type QueueSnapshotsState = {
  snapshots: QueueSnapshot[];
  saveSnapshot: (input: { name: string; preset: BulkQualityPreset; videoIds: string[]; titles?: Record<string, string> }) => QueueSnapshot;
  removeSnapshot: (id: string) => void;
};

export const useQueueSnapshotsStore = create<QueueSnapshotsState>((set, get) => ({
  snapshots: readSnapshots(),
  saveSnapshot(input) {
    const snap: QueueSnapshot = {
      id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: input.name.trim().slice(0, 60) || `Queue (${input.videoIds.length})`,
      createdAt: Date.now(),
      preset: input.preset,
      videoIds: [...new Set(input.videoIds)],
      titles: input.titles ?? {},
    };
    const next = [snap, ...get().snapshots].slice(0, MAX_SNAPSHOTS);
    writeSnapshots(next);
    set({ snapshots: next });
    return snap;
  },
  removeSnapshot(id) {
    const next = get().snapshots.filter((s) => s.id !== id);
    writeSnapshots(next);
    set({ snapshots: next });
  },
}));
