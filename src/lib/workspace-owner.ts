import { browserStorage } from "./browser-storage.ts";

export const PERSONAL_KEYS = {
  bookmarks: "velo-bookmarks:v1",
  collections: "velo-collections:v1",
  prompts: "velo-custom-prompts:v1",
  searches: "velo-recent-searches:v1",
  snapshots: "velo.queue_snapshots.v1",
  watch: "velo-watch",
} as const;

let scope = { owner: "guest" };
type Area = keyof typeof PERSONAL_KEYS;
const listeners = new Set<() => void>();
const readers = new Map<Area, () => void>();

/** Compare the object after asynchronous work. A → B → A is a new session too. */
export function workspaceScope() {
  return scope;
}

export function workspaceKey(area: Area) {
  return `${PERSONAL_KEYS[area]}:${scope.owner}`;
}

/** Stores register on first import so account switches don't load lazy panels. */
export function onWorkspaceChange(hydrate: () => void) {
  listeners.add(hydrate);
}

export function onWorkspaceData(area: Area, hydrate: () => void) {
  readers.set(area, hydrate);
}

/** Re-read current storage on cross-tab changes without replaying session cleanup. */
export function reconcileWorkspaceData(key: string | null) {
  for (const [area, hydrate] of readers) {
    if (key === null || key === workspaceKey(area)) hydrate();
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => reconcileWorkspaceData(event.key));
}

export function adoptWorkspace(owner: string) {
  if (scope.owner === owner) return;
  scope = { owner };
  for (const hydrate of listeners) hydrate();
  reconcileWorkspaceData(null);
}

function unclaimedAreas(storage: Storage) {
  return (Object.keys(PERSONAL_KEYS) as Area[]).filter(
    (area) =>
      storage.getItem(PERSONAL_KEYS[area]) !== null && storage.getItem(workspaceKey(area)) === null,
  );
}

export function hasLegacyWorkspace(storage = browserStorage()) {
  try {
    return unclaimedAreas(storage).length > 0;
  } catch {
    return false;
  }
}

/** Only on explicit user request. Never replace existing owner data. */
export function claimLegacyWorkspace(storage = browserStorage()) {
  let moved = 0;
  for (const area of unclaimedAreas(storage)) {
    const raw = storage.getItem(PERSONAL_KEYS[area]);
    if (raw === null) continue;
    storage.setItem(workspaceKey(area), raw);
    readers.get(area)?.();
    storage.removeItem(PERSONAL_KEYS[area]);
    moved++;
  }
  return moved;
}
