import { useLayoutEffect } from "react";
import { accountOwnerId, isolateBrowserSession } from "@/lib/history-store";

/** Switch before paint. Lazy stores subscribe to workspace changes on first import. */
export function useAccountScope(userId: string | null | undefined, isPending: boolean) {
  useLayoutEffect(() => {
    isolateBrowserSession(isPending ? "_pending" : accountOwnerId(userId));
  }, [userId, isPending]);
}
