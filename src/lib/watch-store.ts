import type { FeedVideo } from "./watch-feed.ts";
import { buildUnifiedTimeline } from "./watch-tools.ts";
import { browserStorage } from "./browser-storage.ts";
import { onWorkspaceData, workspaceKey, workspaceScope } from "./workspace-owner.ts";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type WatchedChannel = {
  channelId: string;
  title: string;
  /** Epoch ms of the newest video the user has already seen (their "read" line). */
  lastSeenMs: number;
  /** Delivered uploads at the latest timestamp, independent of the read line. */
  notified?: { at: number; ids: string[] };
  addedAt: number;
  tags?: string[];
  /** When true, channel stays subscribed but is hidden from the unified timeline & alerts. */
  muted?: boolean;
  /** Pin favorite channels to the top of the Channels grid. */
  pinned?: boolean;
  /** Optional local note attached to this channel. */
  note?: string;
};

export type WatchAutoRefreshMinutes = 0 | 15 | 30 | 60;

type WatchState = {
  channels: WatchedChannel[];
  autoRefreshMinutes: WatchAutoRefreshMinutes;
  notificationsEnabled: boolean;
  keywordAlerts: string[];
  dismissedVideoIds: string[];
  add: (channel: Omit<WatchedChannel, "addedAt" | "lastSeenMs"> & { lastSeenMs?: number }) => void;
  addMany: (channels: Array<Omit<WatchedChannel, "addedAt" | "lastSeenMs"> & { lastSeenMs?: number }>) => number;
  remove: (channelId: string) => void;
  notifyUploads: (
    feeds: Record<string, FeedVideo[]>, deliver: (count: number) => void, active?: () => boolean,
  ) => Promise<void>;
  markSeen: (channelId: string, ms: number) => void;
  markAllSeen: (newestByChannel: Record<string, number>) => void;
  setTags: (channelId: string, tags: string[]) => void;
  toggleMute: (channelId: string) => void;
  togglePin: (channelId: string) => void;
  setNote: (channelId: string, note: string) => void;
  setKeywordAlerts: (keywords: string[]) => void;
  dismissVideo: (videoId: string) => void;
  clearDismissed: () => void;
  setAutoRefreshMinutes: (mins: WatchAutoRefreshMinutes) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  replaceAll: (channels: WatchedChannel[]) => void;
};

export const WATCH_VERSION = 3;

function watchData(persisted: unknown) {
  const prior = persisted as {
    channels?: unknown;
    autoRefreshMinutes?: unknown;
    notificationsEnabled?: unknown;
    keywordAlerts?: unknown;
    dismissedVideoIds?: unknown;
  } | null;
  const channels = Array.isArray(prior?.channels) ? (prior.channels as WatchedChannel[]) : [];
  const autoRefreshMinutes: WatchAutoRefreshMinutes =
    prior?.autoRefreshMinutes === 15 || prior?.autoRefreshMinutes === 30 || prior?.autoRefreshMinutes === 60
      ? prior.autoRefreshMinutes
      : 0;
  const keywordAlerts = Array.isArray(prior?.keywordAlerts)
    ? prior.keywordAlerts.filter((k): k is string => typeof k === "string")
    : [];
  const dismissedVideoIds = Array.isArray(prior?.dismissedVideoIds)
    ? prior.dismissedVideoIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    channels,
    autoRefreshMinutes,
    notificationsEnabled: prior?.notificationsEnabled === true,
    keywordAlerts,
    dismissedVideoIds,
  };
}

export function readWatchData() {
  try {
    const raw = browserStorage().getItem(workspaceKey("watch"));
    return watchData(raw ? JSON.parse(raw).state : null);
  } catch {
    return watchData(null);
  }
}

type NotificationMark = NonNullable<WatchedChannel["notified"]>;

function latestMark(a?: NotificationMark, b?: NotificationMark) {
  if (!a || !b) return a ?? b;
  if (a.at !== b.at) return a.at > b.at ? a : b;
  return { at: a.at, ids: [...new Set([...a.ids, ...b.ids])] };
}

async function withAlertLock(notify: () => void) {
  const scope = workspaceScope();
  const run = () => {
    if (scope === workspaceScope()) notify();
  };
  if (typeof window !== "undefined" && window.navigator?.locks) {
    await window.navigator.locks.request(workspaceKey("watch"), run);
  } else run();
}

export const useWatchStore = create<WatchState>()(
  persist(
    (commit) => {
      // Delivery cannot be undone on quota failure. Keep those marks in this
      // workspace session and retry the write on the next poll.
      const unsaved = new WeakMap<ReturnType<typeof workspaceScope>, Map<string, NotificationMark>>();
      // Metadata and settings persist as one document. A restore in another
      // tab can complete before this tab receives its storage event.
      function set(change: Partial<WatchState> | ((state: WatchState) => Partial<WatchState>)) {
        commit((state) => {
          const current = { ...state, ...readWatchData() };
          return { ...current, ...(typeof change === "function" ? change(current) : change) };
        });
      }
      return {
        channels: [],
        autoRefreshMinutes: 0,
        notificationsEnabled: false,
        keywordAlerts: [],
        dismissedVideoIds: [],
        add: (channel) =>
          set((state) => {
            if (state.channels.some((c) => c.channelId === channel.channelId)) return state;
            return {
              channels: [
                {
                  ...channel,
                  tags: channel.tags ?? [],
                  lastSeenMs: channel.lastSeenMs ?? Date.now(),
                  addedAt: Date.now(),
                },
                ...state.channels,
              ],
            };
          }),
        addMany: (incoming) => {
          let added = 0;
          set((state) => {
            const existing = new Set(state.channels.map((c) => c.channelId));
            const fresh: WatchedChannel[] = [];
            const now = Date.now();
            for (const ch of incoming) {
              if (existing.has(ch.channelId)) continue;
              existing.add(ch.channelId);
              fresh.push({
                channelId: ch.channelId,
                title: ch.title,
                tags: ch.tags ?? [],
                lastSeenMs: ch.lastSeenMs ?? now,
                addedAt: now,
              });
            }
            added = fresh.length;
            return added ? { channels: [...fresh, ...state.channels] } : state;
          });
          return added;
        },
        remove: (channelId) =>
          set((state) => ({ channels: state.channels.filter((c) => c.channelId !== channelId) })),
        notifyUploads: (feeds, deliver, active) => withAlertLock(() => {
          if (active && !active()) return;
          const scope = workspaceScope();
          const current = readWatchData();
          if (!current.notificationsEnabled) return;
          const fresh = buildUnifiedTimeline(current.channels, feeds, {
            onlyNew: true,
            dismissedVideoIds: new Set(current.dismissedVideoIds),
          });
          const retry = unsaved.get(scope);
          const marks = new Map<string, NotificationMark>();
          for (const ch of current.channels) {
            const mark = latestMark(ch.notified, retry?.get(ch.channelId));
            if (mark) marks.set(ch.channelId, mark);
          }
          const ids = new Set<string>();
          // Process oldest first so advancing a channel never skips siblings.
          for (const video of fresh.reverse()) {
            const mark = marks.get(video.channelId);
            if (mark && video.publishedMs < mark.at) continue;
            const tied = mark?.at === video.publishedMs ? mark.ids : [];
            if (tied.includes(video.id)) continue;
            marks.set(video.channelId, { at: video.publishedMs, ids: [...tied, video.id] });
            ids.add(video.id);
          }
          if (!ids.size && !retry) return;
          if (ids.size) deliver(ids.size);
          try {
            set((state) => ({
              channels: state.channels.map((ch) => {
                const notified = latestMark(ch.notified, marks.get(ch.channelId));
                return notified ? { ...ch, notified } : ch;
              }),
            }));
            unsaved.delete(scope);
          } catch (error) {
            unsaved.set(scope, marks);
            if (ids.size) throw error;
          }
        }),
        markSeen: (channelId, ms) =>
          set((state) => ({
            channels: state.channels.map((c) =>
              c.channelId === channelId ? { ...c, lastSeenMs: Math.max(c.lastSeenMs, ms) } : c,
            ),
          })),
        markAllSeen: (newestByChannel) =>
          set((state) => ({
            channels: state.channels.map((c) => {
              const newest = newestByChannel[c.channelId] ?? c.lastSeenMs;
              return { ...c, lastSeenMs: Math.max(c.lastSeenMs, newest) };
            }),
          })),
        setTags: (channelId, tags) =>
          set((state) => ({
            channels: state.channels.map((c) => (c.channelId === channelId ? { ...c, tags } : c)),
          })),
        toggleMute: (channelId) =>
          set((state) => ({
            channels: state.channels.map((c) => (c.channelId === channelId ? { ...c, muted: !c.muted } : c)),
          })),
        togglePin: (channelId) =>
          set((state) => ({
            channels: state.channels.map((c) => (c.channelId === channelId ? { ...c, pinned: !c.pinned } : c)),
          })),
        setNote: (channelId, note) =>
          set((state) => ({
            channels: state.channels.map((c) =>
              c.channelId === channelId ? { ...c, note: note.trim().slice(0, 280) || undefined } : c,
            ),
          })),
        setKeywordAlerts: (keywordAlerts) =>
          set({
            keywordAlerts: [...new Set(keywordAlerts.map((k) => k.trim().toLowerCase()).filter(Boolean))].slice(0, 20),
          }),
        dismissVideo: (videoId) =>
          set((state) => ({
            dismissedVideoIds: state.dismissedVideoIds.includes(videoId)
              ? state.dismissedVideoIds
              : [videoId, ...state.dismissedVideoIds].slice(0, 500),
          })),
        clearDismissed: () => set({ dismissedVideoIds: [] }),
        setAutoRefreshMinutes: (autoRefreshMinutes) => set({ autoRefreshMinutes }),
        setNotificationsEnabled: (notificationsEnabled) => set({ notificationsEnabled }),
        replaceAll: (channels) => set({ channels }),
      };
    },
    {
      name: workspaceKey("watch"),
      version: WATCH_VERSION,
      storage: createJSONStorage(() => ({
        getItem: (name) => {
          try {
            const raw = browserStorage().getItem(name);
            return raw && JSON.parse(raw) ? raw : null;
          } catch {
            return null;
          }
        },
        setItem: (name, value) => browserStorage().setItem(name, value),
        removeItem: (name) => browserStorage().removeItem(name),
      })),
      migrate: (persisted) => watchData(persisted) as WatchState,
      // A missing shelf must reset every field on an account switch.
      merge: (persisted, current) => ({ ...current, ...watchData(persisted) }),
    },
  ),
);

onWorkspaceData("watch", () => {
  useWatchStore.persist.setOptions({ name: workspaceKey("watch") });
  void useWatchStore.persist.rehydrate();
});
