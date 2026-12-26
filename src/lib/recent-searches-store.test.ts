import assert from "node:assert/strict";
import { test } from "node:test";
import { hydrateRecentSearches, useRecentSearchesStore, writeRecentSearches } from "./recent-searches-store.ts";

test("recent searches store records natural queries, skips raw URLs, deduplicates, and clears", () => {
  useRecentSearchesStore.getState().clear();
  useRecentSearchesStore.getState().record("lofi hip hop");
  useRecentSearchesStore.getState().record("https://www.youtube.com/watch?v=jNQXAC9IVRw");
  useRecentSearchesStore.getState().record("rust tutorial");
  useRecentSearchesStore.getState().record("LOFI HIP HOP");

  const items = useRecentSearchesStore.getState().items;
  assert.deepEqual(items, ["LOFI HIP HOP", "rust tutorial"]);

  useRecentSearchesStore.getState().remove("rust tutorial");
  assert.deepEqual(useRecentSearchesStore.getState().items, ["LOFI HIP HOP"]);

  useRecentSearchesStore.getState().clear();
  assert.deepEqual(useRecentSearchesStore.getState().items, []);
});

test("returning searches are read after hydration while the server snapshot stays empty", () => {
  const before = useRecentSearchesStore.getState().items;
  try {
    writeRecentSearches(["Returning"]);
    assert.deepEqual(useRecentSearchesStore.getInitialState().items, []);
    hydrateRecentSearches();
    assert.deepEqual(useRecentSearchesStore.getState().items, ["Returning"]);
    assert.deepEqual(useRecentSearchesStore.getInitialState().items, []);
  } finally {
    writeRecentSearches(before);
    hydrateRecentSearches();
  }
});
