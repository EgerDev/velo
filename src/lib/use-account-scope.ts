import { useEffect, useRef } from "react";
import { accountOwnerId, isolateBrowserSession } from "@/lib/history-store";

/**
 * Bind Recent and media copies to the signed-in person. The HAR store is only
 * needed after an account actually changes, so keep its parser graph out of
 * startup and load it on demand.
 */
export function useAccountScope(userId: string | null | undefined, isPending: boolean) {
  const previousOwner = useRef<string | null>(null);

  useEffect(() => {
    if (isPending) return;
    const owner = accountOwnerId(userId);
    if (previousOwner.current && previousOwner.current !== owner) {
      void import("@/lib/har-store")
        .then(({ useHarStore }) => useHarStore.getState().clear())
        .catch(() => undefined);
    }
    previousOwner.current = owner;
    isolateBrowserSession(owner);
  }, [userId, isPending]);
}
