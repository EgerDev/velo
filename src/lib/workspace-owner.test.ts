import assert from "node:assert/strict";
import { test } from "node:test";
import { useBookmarksStore } from "./bookmarks-store.ts";
import { browserStorage } from "./browser-storage.ts";
import { useCollectionsStore } from "./collections-store.ts";
import { cookiesForDownload, useCookieStore } from "./cookie-store.ts";
import { useHarStore } from "./har-store.ts";
import { isolateBrowserSession } from "./history-store.ts";
import { useCustomPromptsStore } from "./prompt-store.ts";
import { useQueueSnapshotsStore } from "./queue-snapshots-store.ts";
import { useRecentSearchesStore } from "./recent-searches-store.ts";
import { useWatchStore } from "./watch-store.ts";
import {
  claimLegacyWorkspace,
  PERSONAL_KEYS,
  reconcileWorkspaceData,
  workspaceKey,
  workspaceScope,
} from "./workspace-owner.ts";

test("guest, A, B, A switches reset and reload personal stores and invalidate delayed imports", (t) => {
  const previous = workspaceScope().owner;
  t.after(() => isolateBrowserSession(previous));
  isolateBrowserSession("guest");
  isolateBrowserSession("u:owner-a");
  const scope = workspaceScope();
  const session = "SID=fixture; SAPISID=other; VISITOR_INFO1_LIVE=fixture; LOGIN_INFO=login";
  useCookieStore.getState().setRaw(session, scope);
  useHarStore.setState({ videoIds: ["aaaaaaaaaaa"] });
  useBookmarksStore
    .getState()
    .add({ videoId: "aaaaaaaaaaa", note: "A", timestampSec: 3, videoTitle: "X" });
  useCollectionsStore.getState().createCollection("A");
  useCustomPromptsStore.getState().add({ name: "A", body: "A", description: "A" });
  useRecentSearchesStore.getState().record("A");
  useQueueSnapshotsStore
    .getState()
    .saveSnapshot({ name: "A", videoIds: ["aaaaaaaaaaa"], preset: "720p" });
  useWatchStore.getState().add({ channelId: "UC1", title: "A" });
  useWatchStore.getState().setKeywordAlerts(["a"]);
  useWatchStore.getState().setNotificationsEnabled(true);
  useWatchStore.getState().dismissVideo("aaaaaaaaaaa");
  const current = () => [
    useBookmarksStore.getState().items.length,
    useCollectionsStore.getState().collections.length,
    useCustomPromptsStore.getState().prompts.length,
    useRecentSearchesStore.getState().items.length,
    useQueueSnapshotsStore.getState().snapshots.length,
    useWatchStore.getState().channels.length,
    useWatchStore.getState().keywordAlerts.length,
    useWatchStore.getState().dismissedVideoIds.length,
    useWatchStore.getState().notificationsEnabled,
  ];
  const expected = [1, 2, 1, 1, 1, 1, 1, 1, true];
  assert.deepEqual(current(), expected);
  assert.match(cookiesForDownload(true), /fixture/);
  isolateBrowserSession("u:owner-b");
  assert.deepEqual(current(), [0, 1, 0, 0, 0, 0, 0, 0, false]);
  assert.deepEqual(useHarStore.getState().videoIds, []);
  useCookieStore.getState().setRaw(session, scope);
  assert.equal(cookiesForDownload(true), "");
  isolateBrowserSession("u:owner-a");
  assert.deepEqual(current(), expected);
  useCookieStore.getState().setRaw(session, scope);
  assert.equal(cookiesForDownload(true), "");
});

test("legacy shared data requires opt-in and never replaces an existing personal section", (t) => {
  const previous = workspaceScope().owner;
  const storage = browserStorage();
  t.after(() => {
    storage.removeItem(PERSONAL_KEYS.searches);
    isolateBrowserSession(previous);
  });
  storage.setItem(PERSONAL_KEYS.searches, '["legacy"]');
  isolateBrowserSession("u:legacy");
  assert.deepEqual(useRecentSearchesStore.getState().items, []);
  useCookieStore
    .getState()
    .setRaw("SID=fixture; SAPISID=other; VISITOR_INFO1_LIVE=fixture; LOGIN_INFO=login");
  useHarStore.setState({ videoIds: ["aaaaaaaaaaa"] });
  claimLegacyWorkspace();
  assert.match(cookiesForDownload(true), /fixture/);
  assert.deepEqual(useHarStore.getState().videoIds, ["aaaaaaaaaaa"]);
  assert.deepEqual(useRecentSearchesStore.getState().items, ["legacy"]);
  assert.equal(storage.getItem(PERSONAL_KEYS.searches), null);
  storage.setItem(PERSONAL_KEYS.searches, '["other"]');
  claimLegacyWorkspace();
  assert.deepEqual(useRecentSearchesStore.getState().items, ["legacy"]);
});

test("an external restore refreshes the active owner's lists, prompts and bookmarks before local edits", (t) => {
  const previous = workspaceScope().owner;
  t.after(() => isolateBrowserSession(previous));
  isolateBrowserSession("u:tab");
  const storage = browserStorage();
  storage.setItem(
    workspaceKey("prompts"),
    JSON.stringify([{ id: "id", name: "prompt", body: "hello" }]),
  );
  storage.setItem(
    workspaceKey("bookmarks"),
    JSON.stringify([{ id: "id", videoId: "a", timestampSec: 0 }]),
  );
  storage.setItem(
    workspaceKey("collections"),
    JSON.stringify([{ id: "list", name: "old", items: [] }]),
  );
  reconcileWorkspaceData("velo-bookmarks:v1:u:another");
  assert.equal(useBookmarksStore.getState().items.length, 0);
  for (const area of ["prompts", "bookmarks", "collections"] as const)
    reconcileWorkspaceData(workspaceKey(area));
  useBookmarksStore.getState().add({ videoId: "b", timestampSec: 0, videoTitle: "b", note: "new" });
  useCollectionsStore.getState().createCollection("new");
  useCustomPromptsStore.getState().add({ body: "new", name: "new", description: "" });
  assert.equal(useBookmarksStore.getState().items.length, 2);
  assert.equal(useCollectionsStore.getState().collections.length, 3);
  assert.equal(useCustomPromptsStore.getState().prompts.length, 2);
});

test("mutations incorporate another tab's restore even before the storage event arrives", (t) => {
  const previous = workspaceScope().owner;
  t.after(() => isolateBrowserSession(previous));
  isolateBrowserSession("u:before-event");
  const storage = browserStorage();
  storage.setItem(
    workspaceKey("prompts"),
    JSON.stringify([{ id: "id", name: "prompt", body: "hello" }]),
  );
  storage.setItem(
    workspaceKey("bookmarks"),
    JSON.stringify([{ id: "id", videoId: "a", timestampSec: 0 }]),
  );
  storage.setItem(
    workspaceKey("collections"),
    JSON.stringify([{ id: "list", name: "old", items: [] }]),
  );
  storage.setItem(
    workspaceKey("watch"),
    JSON.stringify({
      state: {
        channels: [{ channelId: "UC1", title: "original" }],
        keywordAlerts: ["remote"],
      },
      version: 3,
    }),
  );
  storage.setItem(workspaceKey("searches"), JSON.stringify(["remote"]));
  storage.setItem(
    workspaceKey("snapshots"),
    JSON.stringify([{ id: "remote", videoIds: ["remote"] }]),
  );
  assert.equal(useBookmarksStore.getState().items.length, 0);
  useBookmarksStore.getState().add({ videoId: "b", timestampSec: 0, videoTitle: "b", note: "new" });
  useCollectionsStore.getState().createCollection("new");
  useCustomPromptsStore.getState().add({ body: "new", name: "new", description: "" });
  useWatchStore.getState().add({ channelId: "UC2", title: "new" });
  useRecentSearchesStore.getState().record("new");
  useQueueSnapshotsStore.getState().saveSnapshot({ name: "new", videoIds: ["b"], preset: "720p" });
  assert.equal(useBookmarksStore.getState().items[1]?.id, "id");
  assert.equal(useCollectionsStore.getState().collections[1]?.id, "list");
  assert.equal(useCustomPromptsStore.getState().prompts[1]?.id, "id");
  assert.equal(useWatchStore.getState().channels[1]?.channelId, "UC1");
  assert.deepEqual(useWatchStore.getState().keywordAlerts, ["remote"]);
  assert.deepEqual(useRecentSearchesStore.getState().items, ["new", "remote"]);
  assert.equal(useQueueSnapshotsStore.getState().snapshots[1]?.id, "remote");
});
