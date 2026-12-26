import { onWorkspaceChange, workspaceScope } from "./workspace-owner.ts";
import { create } from "zustand";
import { parseCookieImport } from "./cookies.ts";

type CookieState = {
  raw: string;
  count: number;
  error: string | null;
  owner: ReturnType<typeof workspaceScope> | null;
  setRaw: (raw: string, owner?: ReturnType<typeof workspaceScope>) => void;
  clear: () => void;
};

const COOKIE_PERSIST_KEY = "velo-yt-cookies";

export function scrubCookiePersist() {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(COOKIE_PERSIST_KEY);
  } catch {
    /* private mode */
  }
}

export const useCookieStore = create<CookieState>()((set) => ({
  raw: "",
  count: 0,
  error: null,
  owner: null,
  setRaw: (raw, owner = workspaceScope()) => {
    if (owner !== workspaceScope()) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      set({ owner: null, raw: "", count: 0, error: null });
      return;
    }
    try {
      const parsed = parseCookieImport(trimmed);
      set({ owner, raw: parsed.netscape, count: parsed.count, error: null });
    } catch (err) {
      set({
        owner,
        raw: trimmed,
        count: 0,
        error: err instanceof Error ? err.message : "Could not parse cookies.",
      });
    }
  },
  clear: () => set({ owner: null, raw: "", count: 0, error: null }),
}));

onWorkspaceChange(() => useCookieStore.getState().clear());

export function cookiesForDownload(signedIn: boolean | null | undefined): string {
  if (signedIn !== true) return "";
  const state = useCookieStore.getState();
  return state.owner === workspaceScope() ? state.raw : "";
}
