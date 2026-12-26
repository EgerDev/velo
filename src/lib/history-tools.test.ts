import assert from "node:assert/strict";
import { test } from "node:test";
import type { HistoryItem } from "./history-store.ts";
import {
  buildCollectionShareLink,
  collectionShareIds,
  buildDailyActivitySeries,
  computeDownloadStats,
  exportCollectionJson,
  exportCollectionM3u8,
  exportCollectionMarkdown,
  exportHistoryCsv,
  filterHistoryItems,
} from "./history-tools.ts";

const NOW = 1_700_000_000_000;
const ITEMS: HistoryItem[] = [
  {
    id: "jNQXAC9IVRw",
    title: "Me at the zoo",
    author: "jawed",
    thumbnail: "",
    duration: 19,
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    lastItag: 137,
    lastPreset: "Full HD · MP4",
    lastExt: "mp4",
    downloadedAt: NOW - 3600_000,
  },
  {
    id: "aqz-KE-bpKQ",
    title: "Big Buck Bunny OST",
    author: "Blender",
    thumbnail: "",
    duration: 600,
    url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    lastItag: 140,
    lastPreset: "Audio · M4A",
    lastExt: "m4a",
    downloadedAt: NOW - 10 * 86400_000,
  },
];

test("filterHistoryItems filters by audio/video kind and query", () => {
  assert.equal(filterHistoryItems(ITEMS, { kind: "audio" }).length, 1);
  assert.equal(filterHistoryItems(ITEMS, { kind: "video" }).length, 1);
  assert.equal(filterHistoryItems(ITEMS, { query: "blender" }).length, 1);
});

test("exportHistoryCsv outputs valid RFC-4180 CSV", () => {
  const csv = exportHistoryCsv(ITEMS);
  assert.ok(csv.startsWith("id,title,author,duration_sec,preset,ext,downloaded_at,url\n"));
  assert.ok(csv.includes("Me at the zoo"));
});

test("computeDownloadStats tallies counts, runtime, 7-day window, and top channels", () => {
  const stats = computeDownloadStats(ITEMS, NOW);
  assert.equal(stats.totalDownloads, 2);
  assert.equal(stats.videoCount, 1);
  assert.equal(stats.audioCount, 1);
  assert.equal(stats.totalDurationSec, 619);
  assert.equal(stats.last7DaysCount, 1);
  assert.equal(stats.uniqueChannels, 2);
});

test("notes/tags search, 14-day activity chart, and collection export suite work", () => {
  const tagged: HistoryItem[] = [
    { ...ITEMS[0], note: "Great historical clip", tags: ["archive", "classic"] },
    ITEMS[1],
  ];
  assert.equal(filterHistoryItems(tagged, { query: "historical" }).length, 1);
  assert.equal(filterHistoryItems(tagged, { query: "#classic" }).length, 1);

  const series = buildDailyActivitySeries(ITEMS, 14, NOW);
  assert.equal(series.length, 14);
  assert.equal(series.reduce((s, p) => s + p.count, 0), 2);

  const col = {
    id: "fav",
    name: "Favorites",
    createdAt: 1,
    items: [
      {
        id: "jNQXAC9IVRw",
        title: "Me at the zoo",
        author: "jawed",
        thumbnail: "",
        duration: 19,
        url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        savedAt: 1,
      },
    ],
  };
  assert.ok(exportCollectionMarkdown(col).includes("# Favorites"));
  assert.ok(exportCollectionM3u8(col).includes("#EXTINF:19"));
  assert.ok(exportCollectionJson(col).includes("jNQXAC9IVRw"));
  assert.equal(
    buildCollectionShareLink("https://velo.app", col),
    "https://velo.app/?tab=bulk&batch=jNQXAC9IVRw",
  );
});

test("a 41-video list reports the bounded share count and keeps the full JSON manifest", () => {
  const items = Array.from({ length: 41 }, (_, i) => ({
    ...ITEMS[0], savedAt: NOW, id: String(i).padStart(11, "0"),
  }));
  const list = { id: "a", name: "Study", items, createdAt: NOW };
  const ids = collectionShareIds(list);
  const link = new URL(buildCollectionShareLink("https://velo.app", list));
  assert.equal(ids.length, 40);
  assert.deepEqual(link.searchParams.get("batch")?.split(","), ids);
  assert.deepEqual(JSON.parse(exportCollectionJson(list)).items, items);
});
