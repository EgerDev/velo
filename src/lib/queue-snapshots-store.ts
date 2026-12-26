import { browserStorage } from "./browser-storage.ts";
import { onWorkspaceData, workspaceKey } from "./workspace-owner.ts";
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

const MAX_SNAPSHOTS = 25;

function readSnapshots(): QueueSnapshot[] {
  try {
    const raw = browserStorage().getItem(workspaceKey("snapshots"));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s.id === "string" && Array.isArray(s.videoIds)) : [];
  } catch {
    return [];
  }
}

function writeSnapshots(list: QueueSnapshot[]) {
  try {
    browserStorage().setItem(workspaceKey("snapshots"), JSON.stringify(list.slice(0, MAX_SNAPSHOTS)));
    return true;
  } catch {
    return false;
  }
}

type QueueSnapshotsState = {
  snapshots: QueueSnapshot[];
  saveSnapshot: (input: { name: string; preset: BulkQualityPreset; videoIds: string[]; titles?: Record<string, string> }) => QueueSnapshot | null;
  removeSnapshot: (id: string) => void;
};

export const useQueueSnapshotsStore = create<QueueSnapshotsState>((set) => ({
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
    const next = [snap, ...readSnapshots()].slice(0, MAX_SNAPSHOTS);
    if (!writeSnapshots(next)) return null;
    set({ snapshots: next });
    return snap;
  },
  removeSnapshot(id) {
    const next = readSnapshots().filter((s) => s.id !== id);
    writeSnapshots(next);
    set({ snapshots: next });
  },
}));

onWorkspaceData("snapshots", () => useQueueSnapshotsStore.setState({ snapshots: readSnapshots() }));
