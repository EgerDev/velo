import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export type WatchedChannel = {
  channelId: string;
  title: string;
  /** Epoch ms of the newest video the user has already seen (their "read" line). */
  lastSeenMs: number;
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

const WATCH_STORE_KEY = "velo-watch";

const noopStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

export const useWatchStore = create<WatchState>()(
  persist(
    (set) => ({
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
      markSeen: (channelId, ms) =>
        set((state) => ({
          channels: state.channels.map((c) =>
            c.channelId === channelId ? { ...c, lastSeenMs: Math.max(c.lastSeenMs, ms) } : c,
          ),
        })),
      markAllSeen: (newestByChannel) =>
        set((state) => ({
          channels: state.channels.map((c) => {
            const newest = newestByChannel[c.channelId] ?? Date.now();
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
    }),
    {
      name: WATCH_STORE_KEY,
      version: 3,
      // `window`, not `typeof localStorage`: Node >= 25 has a method-less global stub.
      storage: createJSONStorage(() =>
        typeof window !== "undefined" ? window.localStorage : noopStorage,
      ),
      // Without a migrate, a version bump makes zustand DISCARD the persisted
      // payload — the user's whole watch list. Carry the channels across.
      migrate: (persisted) => {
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
        } as WatchState;
      },
    },
  ),
);

if (typeof window !== "undefined") {
  // Every mutation persists the WHOLE channels array, so a tab holding a stale
  // copy silently drops what another tab added. `storage` fires only in the
  // other tabs, so rehydrating here keeps each tab's next write on top of the
  // latest state instead of clobbering it.
  window.addEventListener("storage", (event) => {
    if (event.key !== WATCH_STORE_KEY) return;
    void useWatchStore.persist.rehydrate();
  });
}
