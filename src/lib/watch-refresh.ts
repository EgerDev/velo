import type { FeedVideo } from "./watch-feed.ts";

export type FeedState = {
  status: "loading" | "ready" | "error";
  videos: FeedVideo[];
  message?: string;
};

type Feeds = Record<string, FeedState>;

/** Initial loads, individual retries and polls share the same four slots. */
export function createWatchRefresh(
  fetchVideos: (id: string, signal: AbortSignal) => Promise<FeedVideo[]>,
  publish: (feeds: Feeds) => void,
) {
  let feeds: Feeds = {};
  let running = 0;
  const queue: Array<() => void> = [];
  const pending = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let batch: Promise<Feeds> | undefined;

  function pump() {
    while (running < 4 && queue.length) queue.shift()!();
  }

  function update(id: string, state: FeedState) {
    feeds = { ...feeds, [id]: state };
    publish(feeds);
  }

  function enqueue(id: string): Promise<void> {
    const existing = pending.get(id);
    if (existing) return existing.done;
    const videos = feeds[id]?.videos ?? [];
    const controller = new AbortController();
    const { signal } = controller;
    const done = new Promise<void>((resolve) => {
      queue.push(async () => {
        if (signal.aborted) return resolve();
        running++;
        try {
          const fresh = await fetchVideos(id, signal);
          if (!signal.aborted) update(id, { status: "ready", videos: fresh });
        } catch (error) {
          if (!signal.aborted) update(id, {
            status: "error",
            videos,
            message: error instanceof Error ? error.message : "Feed unavailable.",
          });
        } finally {
          if (!signal.aborted) pending.delete(id);
          running--;
          resolve();
          pump();
        }
      });
    });
    pending.set(id, { controller, done });
    return done;
  }

  // Publish loading rows together, even for a large subscription import.
  function load(ids: string[]) {
    const next = { ...feeds };
    for (const id of ids) next[id] = { status: "loading", videos: feeds[id]?.videos ?? [] };
    feeds = next;
    const done = Promise.all(ids.map(enqueue));
    publish(feeds);
    pump();
    return done;
  }

  return {
    load: (id: string) => load([id]),
    seed(id: string, videos: FeedVideo[]) {
      pending.get(id)?.controller.abort();
      pending.delete(id);
      update(id, { status: "ready", videos });
    },
    sync(ids: string[]) {
      const retained = new Set(ids);
      const removed = Object.keys(feeds).filter((id) => !retained.has(id));
      if (removed.length) {
        feeds = { ...feeds };
        for (const id of removed) {
          pending.get(id)?.controller.abort();
          pending.delete(id);
          delete feeds[id];
        }
        publish(feeds);
      }
      const missing = ids.filter((id) => !feeds[id]);
      if (missing.length) void load(missing);
    },
    refreshAll(ids: string[]) {
      // Join an overlapping poll even if some of its channels already finished.
      if (!batch) {
        batch = load(ids).then(() => {
          batch = undefined;
          return feeds;
        });
      }
      return batch;
    },
    clear() {
      for (const { controller } of pending.values()) controller.abort();
      pending.clear();
      feeds = {};
    },
  };
}
