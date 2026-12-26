import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { browserStorage } from "./browser-storage.ts";
import { workspaceKey } from "./workspace-owner.ts";
import { exportCollectionJson } from "./history-tools.ts";
import { createWorkspaceBackup, parseWorkspaceBackup, restoreWorkspace, FULL_BACKUP_SCOPE } from "./workspace-backup.ts";
import { sanitizeCollections, useCollectionsStore } from "./collections-store.ts";

const VIDEO = {
  id: "jNQXAC9IVRw",
  title: "Me at the zoo",
  author: "jawed",
  thumbnail: "",
  duration: 19,
  url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
};

test("sanitizeCollections always guarantees Favorites exists and drops malformed items", () => {
  const clean = sanitizeCollections([{ id: "study", name: "Study", items: [VIDEO, { bad: true }] }]);
  assert.equal(clean[0].id, "favorites");
  assert.equal(clean[1].items.length, 1);
});

function cleanLists(t: TestContext) {
  const store = useCollectionsStore.getState();
  const storage = browserStorage();
  const key = workspaceKey("collections");
  const before = storage.getItem(key);
  t.after(() => {
    t.mock.restoreAll();
    if (before === null) storage.removeItem(key);
    else storage.setItem(key, before);
    useCollectionsStore.setState({ collections: store.collections });
  });
  store.replaceAll([]);
  return store;
}

test("useCollectionsStore toggles favorites and manages custom collections", (t) => {
  cleanLists(t);
  assert.equal(useCollectionsStore.getState().toggleFavorite(VIDEO), true);
  assert.equal(useCollectionsStore.getState().isFavorite(VIDEO.id), true);
  assert.equal(useCollectionsStore.getState().toggleFavorite(VIDEO), false);
  assert.equal(useCollectionsStore.getState().isFavorite(VIDEO.id), false);

  const created = useCollectionsStore.getState().createCollection("Podcasts");
  assert.ok(created);
  useCollectionsStore.getState().toggleVideoInCollection(created.id, VIDEO);
  assert.equal(useCollectionsStore.getState().collections.find((c) => c.id === created.id)?.items.length, 1);
  useCollectionsStore.getState().deleteCollection(created.id);
  assert.equal(useCollectionsStore.getState().collections.some((c) => c.id === created.id), false);
});

test("custom lists accept, export, restore and remove entries without overflowing", async (t) => {
  const store = cleanLists(t);
  const list = store.createCollection("Study");
  assert.ok(list);
  assert.equal(store.toggleVideoInCollection(list.id, VIDEO), true);
  const collections = useCollectionsStore.getState().collections;
  const manifest = exportCollectionJson(collections[1]);
  assert.equal(JSON.parse(manifest).items[0].id, VIDEO.id);
  assert.equal(parseWorkspaceBackup(manifest).backup, null);
  assert.equal(collections[0].items.length, 0);
  const { backup } = parseWorkspaceBackup(JSON.stringify(createWorkspaceBackup({ collections })));
  assert.ok(backup);
  store.deleteCollection(list.id);
  await restoreWorkspace(backup, FULL_BACKUP_SCOPE);
  assert.deepEqual(useCollectionsStore.getState().collections, collections);
  store.removeVideoFromCollection(list.id, VIDEO.id);
  assert.equal(useCollectionsStore.getState().collections[1].items.length, 0);
  const full = Array.from({ length: 200 }, (_, i) => ({ ...VIDEO, id: String(i), savedAt: 1 }));
  store.replaceAll([{ ...list, items: full }]);
  assert.equal(store.toggleVideoInCollection(list.id, VIDEO), null);
  assert.deepEqual(useCollectionsStore.getState().collections[1].items, full);
  store.replaceAll([list]);
  for (let i = 0; i < 28; i++) assert.ok(store.createCollection(`List ${i}`));
  assert.equal(store.createCollection("Overflow"), null);
  assert.equal(useCollectionsStore.getState().collections.length, 30);
  assert.equal(JSON.parse(browserStorage().getItem(workspaceKey("collections"))!).length, 30);
  assert.equal(sanitizeCollections(Array.from({ length: 30 }, (_, i) => ({ id: String(i) }))).length, 30);
});

test("list actions keep the requested membership when another tab has already changed it", (t) => {
  const store = cleanLists(t);
  const list = store.createCollection("Research")!;
  const storage = browserStorage();
  const key = workspaceKey("collections");
  const before = storage.getItem(key)!;
  const remote = JSON.parse(before);
  remote[1].items = [{ ...VIDEO, savedAt: 1 }];
  storage.setItem(key, JSON.stringify(remote));
  assert.equal(store.toggleVideoInCollection(list.id, VIDEO, true), true);
  assert.deepEqual(useCollectionsStore.getState().collections[1].items, remote[1].items);
  storage.setItem(key, before);
  assert.equal(store.toggleVideoInCollection(list.id, VIDEO, false), false);
  assert.equal(useCollectionsStore.getState().collections[1].items.length, 0);
});

test("failed writes never publish list or Favorites changes", (t) => {
  const store = cleanLists(t);
  const list = store.createCollection("Study")!;
  store.toggleVideoInCollection(list.id, VIDEO, true);
  const before = useCollectionsStore.getState().collections;
  t.mock.method(browserStorage(), "setItem", () => { throw new Error("quota"); });
  assert.equal(store.toggleFavorite(VIDEO, true), null);
  assert.equal(store.createCollection("Unavailable"), null);
  assert.equal(store.removeVideoFromCollection(list.id, VIDEO.id), false);
  assert.equal(store.deleteCollection(list.id), false);
  assert.deepEqual(useCollectionsStore.getState().collections, before);
});
