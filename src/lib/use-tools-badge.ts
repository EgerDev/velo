import { useEffect, useState } from "react";
import { rememberToolsCheck, TOOLS_CACHE_KEY } from "@/components/mode-tabs";
import { anyBehind } from "@/lib/tool-versions";

export function useToolsBadge(signedIn: boolean) {
  const [toolsBehind, setToolsBehind] = useState(false);
  useEffect(() => {
    if (!signedIn) return;
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    try {
      const last = Number(window.localStorage.getItem(TOOLS_CACHE_KEY) ?? 0);
      if (Date.now() - last < SIX_HOURS) {
        setToolsBehind(window.localStorage.getItem(`${TOOLS_CACHE_KEY}-behind`) === "1");
        return;
      }
    } catch {
      /* ignore */
    }
    let cancelled = false;
    let cancelIdle: (() => void) | undefined;
    const checkWhenIdle = () => {
      void import("@/lib/tool-updates")
        .then(({ checkToolUpdates }) => (cancelled ? null : checkToolUpdates()))
        .then((check) => {
          if (cancelled || !check) return;
          const behind = anyBehind(check.rows);
          setToolsBehind(behind);
          rememberToolsCheck(behind);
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
  }, [signedIn]);
  return { toolsBehind, setToolsBehind };
}
