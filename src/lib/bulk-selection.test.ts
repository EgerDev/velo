import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  calculateQueueStats,
  createBulkItems,
  DEFAULT_BULK_OPTIONS,
  exportUrlList,
  importBatchJson,
} from "./bulk-download.ts";
import { parseBulkQueueSnapshot, serializeBulkQueueSnapshot } from "./bulk-persistence.ts";
import { startBulkQueue } from "./bulk-queue-run.ts";
import { planBulkSelectionToggle } from "./bulk-selection.ts";

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

test("new queue items are selected by default and selection survives queue persistence", () => {
  const [item] = createBulkItems(["jNQXAC9IVRw"], "1080p");
  assert.equal(item.selected, true);
  item.selected = false;
  const restored = parseBulkQueueSnapshot(serializeBulkQueueSnapshot({
    version: 1,
    updatedAt: 1,
    items: [item],
    globalPreset: "1080p",
    expandPlaylists: true,
    playlistLimit: 100,
    outputTemplate: "{title}.{ext}",
    queueOptions: DEFAULT_BULK_OPTIONS,
  }));
  assert.equal(restored?.items[0]?.selected, false);
});

test("queue stats and URL export reflect the selected subset", () => {
  const items = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ"], "1080p");
  items[0].status = "ready";
  items[1].status = "ready";
  items[1].selected = false;
  const stats = calculateQueueStats(items);
  assert.equal(stats.selected, 1);
  assert.equal(stats.hasSelectedWork, true);
  assert.equal(exportUrlList(items), items[0].url);
  items[0].selected = false;
  assert.equal(calculateQueueStats(items).hasSelectedWork, false);
});

test("the queue runner never claims unselected ready items", async () => {
  const items = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ"], "1080p");
  for (const item of items) item.status = "ready";
  items[0].selected = false;
  const itemsRef = { current: items };
  const processed: string[] = [];
  await startBulkQueue({
    isProcessing: false,
    setIsProcessing: () => undefined,
    setIsPaused: () => undefined,
    isProcessingRef: { current: false },
    isPausedRef: { current: false },
    abortControllerRef: { current: null },
    runRef: { current: 0 },
    itemsRef,
    queueOptions: { ...DEFAULT_BULK_OPTIONS, maxConcurrency: 1, staggerDelayMs: 0 },
    mutate: (fn) => {
      itemsRef.current = fn(itemsRef.current);
    },
    processItem: async (item) => {
      processed.push(item.id);
      itemsRef.current = itemsRef.current.map((entry) =>
        entry.id === item.id ? { ...entry, status: "completed", progress: 100 } : entry,
      );
    },
    processTranscriptItems: async () => undefined,
  });
  assert.deepEqual(processed, ["aqz-KE-bpKQ"]);
});


test("selection toggle planning inverts one row and shift-expands ranges from the anchor", () => {
  const items = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ", "5Eqb_-j3FDA", "_bzeabETAAA"], "1080p");
  const single = planBulkSelectionToggle(items, items[1].id, false, null);
  assert.deepEqual(single, { ids: new Set([items[1].id]), selected: false });
  items[3].selected = false;
  const range = planBulkSelectionToggle(items, items[3].id, true, items[1].id);
  assert.deepEqual(range, { ids: new Set(items.slice(1).map((item) => item.id)), selected: true });
});

test("shift-click respects displayed order, hidden rows and a filtered-out anchor", () => {
  const [a, b, c, d] = createBulkItems(["jNQXAC9IVRw", "aqz-KE-bpKQ", "5Eqb_-j3FDA", "_bzeabETAAA"], "1080p");
  const displayed = [c, a, d];
  assert.deepEqual([...planBulkSelectionToggle(displayed, a.id, true, c.id)!.ids], [c.id, a.id]);
  assert.deepEqual([...planBulkSelectionToggle(displayed, d.id, true, b.id)!.ids], [d.id]);
  assert.equal(planBulkSelectionToggle(displayed, b.id, true, a.id), null);
});

test("bulk rows and toolbar expose checkbox, shift-range, and all/none selection controls", () => {
  const row = source("../components/bulk-queue-item.tsx");
  const view = source("../components/bulk-view.tsx");
  const downloader = source("../components/bulk-downloader.tsx");
  assert.match(row, /type="checkbox"/);
  assert.match(row, /onToggleSelect/);
  assert.match(row, /shiftKey/);
  assert.match(view, /Select all/);
  assert.match(view, /Select none/);
  assert.match(downloader, /toggleItemSelected/);
});

test("batch JSON import preserves exported selection state", () => {
  const items = createBulkItems(["jNQXAC9IVRw"], "1080p");
  items[0].selected = false;
  const imported = importBatchJson(JSON.stringify(items), "1080p");
  assert.equal(imported.items[0]?.selected, false);
});
