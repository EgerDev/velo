import assert from "node:assert/strict";
import { test } from "node:test";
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

test("useCollectionsStore toggles favorites and manages custom collections", () => {
  useCollectionsStore.getState().replaceAll([]);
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
