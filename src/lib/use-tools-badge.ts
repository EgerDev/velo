import { useCallback, useEffect, useRef, useState } from "react";
import { anyBehind } from "@/lib/tool-versions";

export const TOOLS_CACHE_KEY = "velo-tools-checked";

/** Six-hour cache behind the Tools tab's attention dot. */
function rememberToolsCheck(behind: boolean) {
  try {
    window.localStorage.setItem(TOOLS_CACHE_KEY, String(Date.now()));
    window.localStorage.setItem(`${TOOLS_CACHE_KEY}-behind`, behind ? "1" : "0");
  } catch {
    /* ignore */
  }
}

export function useToolsBadge(signedIn: boolean) {
  const [toolsBehind, setBadge] = useState(false);
  // A foreground panel result supersedes any scheduled or in-flight idle
  // request. Publish the visible dot and the six-hour cache together.
  const generation = useRef(0);
  const setToolsBehind = useCallback((behind: boolean) => {
    ++generation.current;
    setBadge(behind);
    rememberToolsCheck(behind);
  }, []);
  useEffect(() => {
    if (!signedIn) return;
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    try {
      const last = Number(window.localStorage.getItem(TOOLS_CACHE_KEY) ?? 0);
      if (Date.now() - last < SIX_HOURS) {
        setBadge(window.localStorage.getItem(`${TOOLS_CACHE_KEY}-behind`) === "1");
        return;
      }
    } catch {
      /* ignore */
    }
    const request = generation.current;
    let cancelled = false;
    let cancelIdle: (() => void) | undefined;
    const checkWhenIdle = () => {
      void import("@/lib/tool-updates")
        .then(({ checkToolUpdates }) => (cancelled || request !== generation.current ? null : checkToolUpdates()))
        .then((check) => {
          if (cancelled || request !== generation.current || !check) return;
          setToolsBehind(anyBehind(check.rows));
        })
        .catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === "function") {
      const idleId = window.requestIdleCallback(checkWhenIdle, { timeout: 2000 });
      cancelIdle = () => window.cancelIdleCallback(idleId);
    } else {
      const timerId = window.setTimeout(checkWhenIdle, 1000);
      cancelIdle = () => window.clearTimeout(timerId);
    }
    return () => {
      cancelled = true;
      cancelIdle?.();
    };
  }, [signedIn, setToolsBehind]);
  return { toolsBehind, setToolsBehind };
}
