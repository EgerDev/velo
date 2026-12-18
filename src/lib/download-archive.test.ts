import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDownloadArchiveEntry,
  createEmptyDownloadArchive,
  downloadArchiveKey,
  hasDownloadArchiveEntry,
  parseDownloadArchive,
  readDownloadArchive,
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
