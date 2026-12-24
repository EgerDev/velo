import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";

/** Live offline network indicator — reminds users which local tools stay usable offline. */
export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setOffline(navigator.onLine === false);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 border-b border-warn/30 bg-warn/15 px-3 py-1.5 text-xs text-fg backdrop-blur"
    >
      <WifiOff className="size-3.5 text-warn shrink-0" />
      <span>
        You’re offline — new YouTube lookups are paused, while cached copies, History, Collections, and local Audio Studio tools remain available.
      </span>
    </div>
  );
}
