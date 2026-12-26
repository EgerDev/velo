import assert from "node:assert/strict";
import { test } from "node:test";
import { browserStorage } from "./browser-storage.ts";
import { createWatchRefresh, type FeedState } from "./watch-refresh.ts";
import { useWatchStore } from "./watch-store.ts";
import { adoptWorkspace, workspaceKey, workspaceScope } from "./workspace-owner.ts";
import { createWorkspaceBackup, parseWorkspaceBackup } from "./workspace-backup.ts";

function video(id: string, publishedMs = 1000) {
  return { id, title: id, publishedMs, publishedAt: "", thumbnail: "", description: "", author: "", views: null };
}

test("overlapping initial, individual and batch loads share at most four workers", async () => {
  const ids = Array.from({ length: 13 }, (_, i) => String(i));
  const calls: string[] = [];
  let active = 0;
  let peak = 0;
  const loader = createWatchRefresh(async (id) => {
    calls.push(id);
    peak = Math.max(++active, peak);
    await Promise.resolve();
    active--;
    return [video(id)];
  }, () => {});
  loader.sync(ids);
  const all = loader.refreshAll(ids);
  assert.equal(loader.refreshAll(ids), all);
  await Promise.all([all, loader.load("12")]);
  assert.equal(peak, 4);
  assert.deepEqual(calls, ids);
});

test("refresh preserves prior uploads through outages, retries and ignores removed requests", async () => {
  let feeds: Record<string, FeedState> = {};
  let finish!: (videos: ReturnType<typeof video>[]) => void;
  const late = new Promise<ReturnType<typeof video>[]>((resolve) => { finish = resolve; });
  let attempts = 0;
  const loader = createWatchRefresh(async () => {
    if (++attempts === 1) throw new Error("offline");
    if (attempts === 2) return [video("new")];
    return late;
  }, (next) => { feeds = next; });
  loader.seed("a", [video("old")]);
  const first = loader.load("a");
  assert.equal(feeds.a.status, "loading");
  assert.deepEqual(feeds.a.videos, [video("old")]);
  await first;
  assert.deepEqual(feeds.a, { status: "error", message: "offline", videos: [video("old")] });
  await loader.load("a");
  assert.deepEqual(feeds.a, { status: "ready", videos: [video("new")] });
  const stale = loader.load("a");
  loader.sync([]);
  loader.seed("a", [video("replacement")]);
  finish([video("stale")]);
  await stale;
  assert.deepEqual(feeds.a.videos, [video("replacement")]);
});

test("successful alerts survive rehydration without marking read, muting or dismissing other videos", async (t) => {
  const storage = browserStorage();
  const key = workspaceKey("watch");
  const before = storage.getItem(key);
  t.after(async () => {
    if (before === null) storage.removeItem(key);
    else storage.setItem(key, before);
    await useWatchStore.persist.rehydrate();
  });
  const store = useWatchStore.getState();
  store.replaceAll([
    { channelId: "a", title: "A", addedAt: 1, lastSeenMs: 100 },
    { channelId: "b", title: "B", addedAt: 1, lastSeenMs: 0, muted: true },
  ]);
  store.clearDismissed();
  store.dismissVideo("dismissed");
  store.setNotificationsEnabled(true);
  const feeds = {
    a: [video("first"), video("second", 900), video("dismissed"), video("seen", 100)],
    b: [video("muted")],
  };
  const alerts: number[] = [];
  const notify = () => store.notifyUploads(feeds, (count) => alerts.push(count));
  await assert.rejects(store.notifyUploads(feeds, () => { throw new Error("denied"); }), /denied/);
  await notify();
  await useWatchStore.persist.rehydrate();
  await notify();
  assert.deepEqual(alerts, [2]);
  const watchedChannels = useWatchStore.getState().channels;
  assert.equal(watchedChannels[0].lastSeenMs, 100);
  assert.deepEqual(watchedChannels[0].notified, { at: 1000, ids: ["first"] });
  assert.equal(watchedChannels[1].notified, undefined);
  const snapshot = createWorkspaceBackup({ watchedChannels });
  assert.deepEqual(parseWorkspaceBackup(JSON.stringify(snapshot)).backup?.watchedChannels, watchedChannels);
  feeds.a.push(video("same-time"));
  await notify();
  await notify();
  assert.deepEqual(alerts, [2, 1]);
});

test("workspace lock rechecks the session and retries quota failures without repeating delivery", async (t) => {
  const storage = browserStorage();
  const key = workspaceKey("watch");
  const owner = workspaceScope().owner;
  const before = storage.getItem(key);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(async () => {
    t.mock.restoreAll();
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
    if (before === null) storage.removeItem(key);
    else storage.setItem(key, before);
    adoptWorkspace(owner);
    await useWatchStore.persist.rehydrate();
  });

  const locks: string[] = [];
  let tail = Promise.resolve();
  const request = (name: string, job: () => void) => {
    locks.push(name);
    const next = tail.then(job);
    tail = next.catch(() => {});
    return next;
  };
  Object.defineProperty(globalThis, "window", {
    value: { localStorage: storage, navigator: { locks: { request } } }, configurable: true,
  });
  const store = useWatchStore.getState();
  store.replaceAll([{ channelId: "a", title: "A", addedAt: 1, lastSeenMs: 0 }]);
  store.clearDismissed();
  store.setNotificationsEnabled(true);
  const alerts: number[] = [];
  const notify = (id: string, ms: number) => store.notifyUploads({ a: [video(id, ms)] }, (count) => alerts.push(count));
  const delayed = notify("old", 10);
  adoptWorkspace("u:watch-lock-switch");
  adoptWorkspace(owner);
  await delayed;
  assert.deepEqual(alerts, []);
  await Promise.all([notify("first", 20), notify("first", 20)]);
  assert.deepEqual(locks, [key, key, key]);
  assert.deepEqual(alerts, [1]);

  const fail = t.mock.method(storage, "setItem", () => { throw new Error("quota"); });
  await assert.rejects(notify("second", 30), /quota/);
  await useWatchStore.persist.rehydrate();
  await notify("second", 30);
  fail.mock.restore();
  await notify("second", 30);
  await useWatchStore.persist.rehydrate();
  assert.deepEqual(useWatchStore.getState().channels[0].notified, { at: 30, ids: ["second"] });
  assert.deepEqual(alerts, [1, 1]);
});
