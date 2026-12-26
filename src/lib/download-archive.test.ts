import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDownloadArchiveEntry,
  createEmptyDownloadArchive,
  downloadArchiveKey,
  exportArchiveAsCsv,
  exportArchiveAsJson,
  exportArchiveAsYtdlpText,
  hasDownloadArchiveEntry,
  importUrlsIntoArchive,
  importYtdlpArchiveText,
  parseDownloadArchive,
  readDownloadArchive,
  recordDownloadArchiveEntry,
  updateDownloadArchive,
  removeDownloadArchiveEntry,
  serializeDownloadArchive,
  writeDownloadArchive,
} from "./download-archive.ts";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
}

test("download archive keys are exactly videoId:presetId", () => {
  assert.equal(downloadArchiveKey("jNQXAC9IVRw", "1080p"), "jNQXAC9IVRw:1080p");
  assert.equal(downloadArchiveKey("jNQXAC9IVRw", "transcript"), "jNQXAC9IVRw:transcript");
  assert.throws(() => downloadArchiveKey("", "1080p"), TypeError);
  assert.throws(() => downloadArchiveKey("jNQXAC9IVRw", ""), TypeError);
});

test("archive entries update in place, serialize, and evict the oldest beyond the cap", () => {
  let archive = createEmptyDownloadArchive();
  archive = addDownloadArchiveEntry(archive, {
    videoId: "jNQXAC9IVRw",
    presetId: "1080p",
    title: "Me at the zoo",
    filename: "Me at the zoo.mp4",
    downloadedAt: 100,
  }, 2);
  archive = addDownloadArchiveEntry(archive, {
    videoId: "aqz-KE-bpKQ",
    presetId: "audio",
    title: "Audio",
    filename: "Audio.m4a",
    downloadedAt: 200,
  }, 2);
  archive = addDownloadArchiveEntry(archive, {
    videoId: "5Eqb_-j3FDA",
    presetId: "720p",
    title: "Third",
    filename: "Third.mp4",
    downloadedAt: 300,
  }, 2);
  assert.equal(hasDownloadArchiveEntry(archive, "jNQXAC9IVRw", "1080p"), false);
  assert.equal(hasDownloadArchiveEntry(archive, "aqz-KE-bpKQ", "audio"), true);
  assert.equal(hasDownloadArchiveEntry(archive, "5Eqb_-j3FDA", "720p"), true);

  const roundTrip = parseDownloadArchive(serializeDownloadArchive(archive));
  assert.equal(hasDownloadArchiveEntry(roundTrip, "aqz-KE-bpKQ", "audio"), true);
  assert.equal(roundTrip.entries["aqz-KE-bpKQ:audio"]?.filename, "Audio.m4a");
});

test("corrupt or foreign archive JSON degrades to an empty archive", () => {
  assert.deepEqual(parseDownloadArchive("not json"), createEmptyDownloadArchive());
  assert.deepEqual(parseDownloadArchive('{"version":99,"entries":{}}'), createEmptyDownloadArchive());
  assert.deepEqual(parseDownloadArchive('{"version":1,"entries":{"bad":{"videoId":"x"}}}'), createEmptyDownloadArchive());
});

test("archive storage is isolated per owner", () => {
  const storage = memoryStorage();
  const archive = addDownloadArchiveEntry(createEmptyDownloadArchive(), {
    videoId: "jNQXAC9IVRw",
    presetId: "1080p",
    title: "Me at the zoo",
    filename: "zoo.mp4",
    downloadedAt: 1,
  });
  writeDownloadArchive("u:alice", archive, storage);
  assert.equal(hasDownloadArchiveEntry(readDownloadArchive("u:alice", storage), "jNQXAC9IVRw", "1080p"), true);
  assert.equal(hasDownloadArchiveEntry(readDownloadArchive("u:bob", storage), "jNQXAC9IVRw", "1080p"), false);
  assert.equal(hasDownloadArchiveEntry(readDownloadArchive("guest", storage), "jNQXAC9IVRw", "1080p"), false);
});

test("archive entries can be removed and round-tripped through yt-dlp archive text", () => {
  let archive = createEmptyDownloadArchive();
  const imp = importYtdlpArchiveText(archive, "# comment\nyoutube jNQXAC9IVRw\naqz-KE-bpKQ\ninvalid");
  assert.equal(imp.added, 2);
  archive = imp.archive;
  const exported = exportArchiveAsYtdlpText(archive);
  assert.ok(exported.includes("youtube jNQXAC9IVRw"));
  assert.ok(exported.includes("youtube aqz-KE-bpKQ"));

  const removed = removeDownloadArchiveEntry(archive, "jNQXAC9IVRw:1080p");
  assert.equal(hasDownloadArchiveEntry(removed, "jNQXAC9IVRw", "1080p"), false);
  assert.equal(hasDownloadArchiveEntry(removed, "aqz-KE-bpKQ", "1080p"), true);
});

test("importUrlsIntoArchive pre-seeds URLs and exports CSV & JSON cleanly", () => {
  const seeded = importUrlsIntoArchive(
    createEmptyDownloadArchive(),
    "Watch https://youtu.be/jNQXAC9IVRw and https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    "audio",
  );
  assert.equal(seeded.added, 2);
  assert.equal(hasDownloadArchiveEntry(seeded.archive, "jNQXAC9IVRw", "audio"), true);

  const csv = exportArchiveAsCsv(seeded.archive);
  assert.ok(csv.startsWith("video_id,preset,title,filename,downloaded_at\n"));
  assert.ok(csv.includes("jNQXAC9IVRw,audio"));

  const json = JSON.parse(exportArchiveAsJson(seeded.archive));
  assert.equal(json.count, 2);
});

test("bulk archive imports evict in timestamp order and re-admit evicted IDs without mutating the source", () => {
  const archive = createEmptyDownloadArchive();
  const id = (i: number) => String(i).padStart(11, "0");
  for (let i = 0; i < 2000; i++) {
    archive.entries[downloadArchiveKey(id(i), "1080p")] = {
      videoId: id(i), presetId: "1080p", title: "existing", filename: null,
      // The first two eligible entries tie, the first inserted row is future-dated.
      downloadedAt: i === 0 ? Number.MAX_SAFE_INTEGER : 1,
    };
  }
  Object.freeze(archive.entries);
  const result = importYtdlpArchiveText(archive, [2000, 2000, 1, 2001].map(id).join("\n"));
  assert.equal(result.added, 3);
  assert.equal(Object.keys(result.archive.entries).length, 2000);
  assert.equal(result.archive.entries[id(1) + ":1080p"].title, null);
  assert.equal(archive.entries[id(1) + ":1080p"].title, "existing");
  assert.ok(hasDownloadArchiveEntry(result.archive, id(0), "1080p"));
  for (const i of [2, 3]) assert.ok(!hasDownloadArchiveEntry(result.archive, id(i), "1080p"));
  assert.equal(importUrlsIntoArchive(archive, id(9)).archive, archive);
  assert.throws(() => importUrlsIntoArchive(archive, id(9), "bad:preset"), TypeError);
});

test("an oversized future-dated archive still caps and can evict each incoming row", () => {
  const archive = createEmptyDownloadArchive();
  for (let i = 0; i < 2002; i++) {
    const videoId = String(i).padStart(11, "0");
    archive.entries[downloadArchiveKey(videoId, "audio")] = {
      videoId, presetId: "audio", title: null, filename: null, downloadedAt: Number.MAX_SAFE_INTEGER,
    };
  }
  const { archive: result, added } = importUrlsIntoArchive(archive, "jNQXAC9IVRw aqz-KE-bpKQ", "audio");
  assert.equal(added, 2);
  assert.deepEqual(Object.keys(result.entries), Object.keys(archive.entries).slice(2));
});

test("archive edits use the latest owner data even if the displayed list predates a download", async () => {
  const storage = memoryStorage();
  const owner = "u:archive-edit";
  const first = { videoId: "a0000000001", presetId: "audio", title: "First", filename: null, downloadedAt: 1 };
  const second = { ...first, videoId: "b0000000002", title: "Second" };
  await recordDownloadArchiveEntry(owner, first, storage);
  const displayed = readDownloadArchive(owner, storage);
  await recordDownloadArchiveEntry(owner, second, storage);
  const [key] = Object.keys(displayed.entries);
  const updated = await updateDownloadArchive(owner, (latest) => removeDownloadArchiveEntry(latest, key), storage);
  assert.deepEqual(Object.values(updated!.entries), [second]);
  assert.deepEqual(readDownloadArchive(owner, storage), updated);
  const failed = await updateDownloadArchive(owner, () => createEmptyDownloadArchive(), {
    ...storage, setItem: () => { throw new Error("quota"); },
  });
  assert.equal(failed, null);
  assert.deepEqual(readDownloadArchive(owner, storage), updated);
});
