import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import type { PendingCookieImport } from "@/components/cookie-import";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { scrubCookiePersist, useCookieStore } from "@/lib/cookie-store";
import { workspaceScope } from "@/lib/workspace-owner";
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
  const clear = useCookieStore((state) => state.clear);
  const setRaw = useCookieStore((state) => state.setRaw);
  const [expanded, setExpanded] = useState(false);
  const [pendingImport, setPendingImport] = useState<
    (PendingCookieImport & { accountId: string | null }) | null
  >(null);
  const nextImportId = useRef(0);
  const [vaultRead, setVaultRead] = useState<{
    accountId: string;
    revision?: string;
    status: "loaded" | "failed" | "recovery";
  } | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);

  // Keyed on the id, not the user object: a new object identity per render
  // would re-run this, and each run clears the jar and reloads the vault.
  const userId = user?.id;
  useLayoutEffect(() => {
    clear();
    setVaultRead(null);
  }, [userId, isPending, readAttempt, clear]);

  useEffect(() => {
    scrubCookiePersist();
    if (isPending || !userId) return;
    const scope = workspaceScope();
    let cancelled = false;
    loadVault()
      .then((row) => {
        if (cancelled || scope !== workspaceScope()) return;
        if (row?.cookies) setRaw(row.cookies, scope);
        setVaultRead({ accountId: userId, status: "loaded", revision: row?.revision });
      })
      .catch(() => {
        if (!cancelled && scope === workspaceScope()) setVaultRead({ accountId: userId, status: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [userId, isPending, readAttempt, setRaw]);

  useEffect(() => {
    if (revealSignal > 0) setExpanded(true);
  }, [revealSignal]);

  // Keep this listener available even while the heavy panel is unmounted. A
  // queued extension export opens the panel once the vault loads or the user opens recovery.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin && event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string; netscape?: string } | null;
      if (data?.source !== "velo-extension" || data.type !== "velo-youtube-cookies") return;
      if (typeof data.netscape !== "string") return;
      if (!isPending && !userId) return;
      setPendingImport({
        id: ++nextImportId.current,
        accountId: userId ?? null,
        text: data.netscape,
        source: "the Velo extension",
      });
      setExpanded(true);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [isPending, userId]);

  useEffect(() => {
    if (isPending) return;
    setPendingImport((pending) => {
      if (!userId || !pending) return null;
      if (pending.accountId === null) return { ...pending, accountId: userId };
      return pending.accountId === userId ? pending : null;
    });
  }, [isPending, userId]);

  if (isPending || (!user && !revealSignal)) return null;

  if (!user) {
    return (
      <div id="session-cookies" className="panel mt-6 flex scroll-mt-20 items-center justify-between gap-3 px-4 py-2">
        <p className="text-sm leading-relaxed text-muted">{GUEST.vaultBody}</p>
        <Link
          to="/login"
          aria-label="Sign in to add a YouTube session"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-sm font-medium text-accent underline-offset-4 hover:underline"
        >
          Sign in
        </Link>
      </div>
    );
  }

  if (!expanded) return null;

  if (vaultRead?.accountId !== user.id) {
    return (
      <div id="session-cookies" className="panel mt-8 px-4 py-3 text-xs text-muted" aria-busy="true">
        Loading saved YouTube session…
      </div>
    );
  }

  if (vaultRead.status === "failed") {
    return (
      <div id="session-cookies" className="panel mt-8 flex flex-wrap items-center gap-3 px-4 py-3 text-xs text-muted">
        <p role="status">Could not load your saved YouTube session.</p>
        <Button size="sm" className="min-h-[44px]" variant="outline" onClick={() => setReadAttempt((attempt) => attempt + 1)}>
          Retry
        </Button>
        <Button
          size="sm"
          className="min-h-[44px]"
          variant="outline"
          onClick={() => setVaultRead({ accountId: user.id, status: "recovery" })}
        >
          Open importer
        </Button>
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
        key={user.id}
        initialOpen
        initialRevision={vaultRead.revision}
        revealSignal={revealSignal}
        pendingImport={pendingImport?.accountId === user.id ? pendingImport : null}
        onImportComplete={(id) => setPendingImport((pending) => pending?.id === id ? null : pending)}
      />
    </Suspense>
  );
}
