import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  COLLECTION_MAX_PAGES,
  PLAYLIST_DEFAULT_LIMIT,
  PLAYLIST_MAX_LIMIT,
  collectContinuationItems,
  collectionMetadataCost,
  normalizeCollectionLimit,
  parseTotalItems,
} from "./playlist-pagination.ts";

type FakePage = {
  ids: string[];
  more: boolean;
  next?: FakePage;
};

function pageReader(page: FakePage) {
  return page.ids.map((id) => ({ id }));
}

async function collect(idsByPage: FakePage, limit: number, maxPages = COLLECTION_MAX_PAGES) {
  return collectContinuationItems<FakePage, { id: string }>({
    firstPage: idsByPage,
    limit,
    maxPages,
    readItems: pageReader,
    keyOf: (item) => item.id,
    hasContinuation: (page) => page.more,
    getContinuation: async (page) => {
      if (!page.next) throw new Error("missing continuation fixture");
      return page.next;
    },
  });
}

test("collection limits are explicit and bounded for serverless fan-out", () => {
  assert.equal(PLAYLIST_DEFAULT_LIMIT, 100);
  assert.equal(PLAYLIST_MAX_LIMIT, 500);
  assert.equal(normalizeCollectionLimit(undefined), 100);
  assert.equal(normalizeCollectionLimit(1), 1);
  assert.equal(normalizeCollectionLimit(0), 1);
  assert.equal(normalizeCollectionLimit(999), 500);
  assert.equal(normalizeCollectionLimit(24.9), 24);
  assert.equal(collectionMetadataCost(1), 1);
  assert.equal(collectionMetadataCost(100), 1);
  assert.equal(collectionMetadataCost(101), 2);
  assert.equal(collectionMetadataCost(500), 5);
});

test("playlist total counts parse human labels without inventing a total", () => {
  assert.equal(parseTotalItems("1,234 videos"), 1234);
  assert.equal(parseTotalItems("42 videos"), 42);
  assert.equal(parseTotalItems("1 video"), 1);
  assert.equal(parseTotalItems("N/A"), null);
  assert.equal(parseTotalItems("1.2K videos"), null);
  assert.equal(parseTotalItems("100+ videos"), null);
  assert.equal(parseTotalItems(null), null);
});

test("continuation collection deduplicates overlapping boundary items without dropping new ones", async () => {
  const second: FakePage = { ids: ["b", "c"], more: false };
  const first: FakePage = { ids: ["a", "b"], more: true, next: second };
  const result = await collect(first, 3);
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b", "c"]);
  assert.equal(result.truncated, false);
  assert.equal(result.pages, 2);
});

test("exactly filling the limit at the end of a complete collection is not truncated", async () => {
  const second: FakePage = { ids: ["c"], more: false };
  const first: FakePage = { ids: ["a", "b"], more: true, next: second };
  const result = await collect(first, 3);
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b", "c"]);
  assert.equal(result.truncated, false);
});

test("a live continuation after the limit is honest partial state", async () => {
  const second: FakePage = { ids: ["c"], more: false };
  const first: FakePage = { ids: ["a", "b"], more: true, next: second };
  const result = await collect(first, 2);
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b"]);
  assert.equal(result.truncated, true);
  assert.equal(result.pages, 1);
});

test("unused items already present on the first page also count as truncation", async () => {
  const result = await collect({ ids: ["a", "b", "c"], more: false }, 2);
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b"]);
  assert.equal(result.truncated, true);
});

test("a continuation failure after usable items returns an honest partial collection when tolerated", async () => {
  const result = await collectContinuationItems<FakePage, { id: string }>({
    firstPage: { ids: ["a", "b"], more: true },
    limit: 10,
    readItems: pageReader,
    keyOf: (item) => item.id,
    hasContinuation: (page) => page.more,
    getContinuation: async () => {
      throw new Error("continuation expired");
    },
    stopOnContinuationError: true,
  });
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b"]);
  assert.equal(result.truncated, true);
  assert.equal(result.pages, 1);
});

test("the page safeguard stops extraction and reports partial state", async () => {
  const third: FakePage = { ids: ["d"], more: false };
  const second: FakePage = { ids: ["c"], more: true, next: third };
  const first: FakePage = { ids: ["a", "b"], more: true, next: second };
  const result = await collect(first, 10, 2);
  assert.deepEqual(result.items.map((item) => item.id), ["a", "b", "c"]);
  assert.equal(result.truncated, true);
  assert.equal(result.pages, 2);
});

function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("server functions expose bounded playlist/channel limits and channel resolution", () => {
  const resolve = source("./resolve-video.ts");
  assert.match(resolve, /limit:\s*collectionLimitSchema/);
  assert.match(resolve, /export const resolveChannel/);
  assert.match(resolve, /collectionMetadataCost\(/);
});

test("collection results carry accurate totals and truncation state", () => {
  const types = source("./youtube-types.ts");
  assert.match(types, /totalItems:\s*number \| null/);
  assert.match(types, /truncated:\s*boolean/);
  const server = source("./youtube.server.ts");
  assert.match(server, /collectContinuationItems/);
  assert.match(server, /parseTotalItems/);
  assert.match(server, /resolveYoutubeChannel/);
  assert.match(server, /id === "WL" \|\| id === "LL"[\s\S]*!session\?\.cookie/);
});

test("single-link form recognizes channel input as a collection", () => {
  const home = source("../components/home-single.tsx");
  assert.match(home, /parseChannelInput/);
  assert.match(home, /channelRef\s*=/);
});

test("bulk UI passes an explicit playlist limit to playlist and channel expansion", () => {
  const settings = source("../components/bulk-settings.tsx");
  assert.match(settings, /playlistLimit/);
  const load = source("./bulk-load.ts");
  assert.match(load, /resolveChannel/);
  assert.match(load, /limit:\s*opts\.playlistLimit/);
});
