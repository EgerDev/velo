import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Cookie, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingCookieImport } from "@/components/cookie-import";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { scrubCookiePersist, useCookieStore } from "@/lib/cookie-store";
import { GUEST } from "@/lib/guest-copy";
import { loadVault } from "@/lib/vault";

const loadCookieImport = () => import("@/components/cookie-import");
const CookieImport = lazy(() =>
  loadCookieImport().then((module) => ({ default: module.CookieImport })),
);

/**
 * The session vault is useful, but its import/HAR/guide UI is not startup work.
 * Keep the signed-in shell and the extension bridge mounted, then load the full
 * panel on intent. Guest copy stays synchronous so signed-out visitors never
 * download editor code they cannot use.
 */
export function LazyCookieImport({ revealSignal = 0 }: { revealSignal?: number } = {}) {
  const { user, isPending } = useCurrentUserState();
  const count = useCookieStore((state) => state.count);
  const clear = useCookieStore((state) => state.clear);
  const setRaw = useCookieStore((state) => state.setRaw);
  const [expanded, setExpanded] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingCookieImport | null>(null);

  // Keyed on the id, not the user object: a new object identity per render
  // would re-run this, and each run clears the jar and reloads the vault.
  const userId = user?.id;
  useEffect(() => {
    scrubCookiePersist();
    if (isPending) return;
    if (!userId) {
      clear();
      return;
    }
    clear();
    let cancelled = false;
    loadVault()
      .then((row) => {
        if (cancelled) return;
        if (row?.cookies) setRaw(row.cookies);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId, isPending, clear, setRaw]);

  useEffect(() => {
    if (revealSignal > 0) setExpanded(true);
  }, [revealSignal]);

  // Keep this listener available even while the heavy panel is unmounted. A
  // queued extension export opens the panel, which saves it after hydration.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin && event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string; netscape?: string } | null;
      if (data?.source !== "velo-extension" || data.type !== "velo-youtube-cookies") return;
      if (typeof data.netscape !== "string") return;
      setPendingImport({ id: Date.now(), text: data.netscape, source: "the Velo extension" });
      setExpanded(true);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!isPending && !user) setPendingImport(null);
  }, [isPending, user]);

  if (isPending) {
    return <div className="panel mt-8 h-14 animate-pulse" />;
  }

  if (!user) {
    return (
      <div id="session-cookies" className="panel mt-8 px-5 py-5 scroll-mt-20">
        <p className="flex items-center gap-2 text-sm text-fg font-medium">
          <Lock className="size-4 text-muted" />
          {GUEST.vaultTitle}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted">{GUEST.vaultBody}</p>
        <Button asChild className="mt-4 h-11 w-full text-xs font-semibold">
          <Link to="/login">Sign in to add YouTube Credentials</Link>
        </Button>
      </div>
    );
  }

  if (!expanded) {
    return (
      <div id="session-cookies" className="panel mt-8 scroll-mt-20 overflow-hidden">
        <button
          type="button"
          aria-expanded={false}
          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-elevated/30"
          onClick={() => setExpanded(true)}
          onPointerEnter={() => void loadCookieImport()}
          onFocus={() => void loadCookieImport()}
        >
          <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
            <Cookie className="size-4 text-subtle" />
            YouTube session
            {count > 0 ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/15 px-2 py-0.5 font-mono text-[11px] font-medium text-success">
                <span className="size-1.5 rounded-full bg-success" />
                {count} cookies
              </span>
            ) : (
              <span className="rounded-full bg-elevated px-2 py-0.5 font-mono text-[11px] text-subtle">
                optional
              </span>
            )}
          </span>
          <ChevronDown className="size-4 text-subtle" />
        </button>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div id="session-cookies" className="panel mt-8 px-4 py-3 text-xs text-muted" aria-busy="true">
          Loading session tools…
        </div>
      }
    >
      <CookieImport
        initialOpen
        revealSignal={revealSignal}
        pendingImport={pendingImport}
        onImportComplete={() => setPendingImport(null)}
      />
    </Suspense>
  );
}
