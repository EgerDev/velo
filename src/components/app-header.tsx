import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, Clock, ShieldCheck, ShieldAlert, ShieldQuestion, SlidersHorizontal } from "lucide-react";
import { Wordmark } from "@/components/wordmark";
import { AccountChip } from "@/components/account-chip";
import type { BrowserTab } from "@/components/session-guide";
import { useCookieStore } from "@/lib/cookie-store";
import { describeSessionStatus, type SessionLevel } from "@/lib/session-status";
import { cn } from "@/lib/utils";
import { useHistoryStore, type HistoryItem } from "@/lib/history-store";

const loadHistoryList = () => import("@/components/history-list");
const HistoryList = lazy(() =>
  loadHistoryList().then((module) => ({ default: module.HistoryList })),
);
const PreferencesPanel = lazy(() =>
  import("@/components/preferences-panel").then((module) => ({ default: module.PreferencesPanel })),
);
const SessionGuide = lazy(() =>
  import("@/components/session-guide").then((module) => ({ default: module.SessionGuide })),
);

type AppHeaderProps = {
  downloading: boolean;
  onOpenHistory: (item: HistoryItem) => void;
  onRedownloadHistory: (item: HistoryItem) => void;
  onQueueIds?: (videoIds: string[]) => void;
  /** False until the client has hydrated — history is a browser-only store. */
  historyReady: boolean;
  /** Reveal the session panel further down the page. */
  onReviewSession: () => void;
  onOpenShortcuts?: () => void;
};

const LEVEL_STYLES: Record<SessionLevel, { tone: string; Icon: typeof ShieldCheck }> = {
  ready: { tone: "text-success", Icon: ShieldCheck },
  expiring: { tone: "text-warn", Icon: ShieldAlert },
  expired: { tone: "text-danger", Icon: ShieldAlert },
  unusable: { tone: "text-danger", Icon: ShieldAlert },
  none: { tone: "text-subtle", Icon: ShieldQuestion },
};

/**
 * A dropdown anchored under the header. Hand-rolled rather than pulled from a
 * primitive so it can stay a plain button + region: it closes on outside click
 * and on Escape, and returns focus to its trigger.
 */
function HeaderMenu({
  label,
  icon,
  children,
  align = "right",
  onIntent,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "left" | "right";
  onIntent?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Claim the key so the global Esc shortcut (which fires next, on window)
      // doesn't clear the page underneath the menu.
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="lg:relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={label}
        onFocus={onIntent}
        onPointerEnter={onIntent}
        onClick={() => {
          onIntent?.();
          setOpen((value) => !value);
        }}
        className={cn(
          "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
          open ? "bg-elevated text-fg" : "text-muted hover:bg-elevated/60 hover:text-fg",
        )}
      >
        {icon}
        <span className="hidden lg:inline">{label}</span>
      </button>
      {open ? (
        <div
          id={panelId}
          data-header-panel
          className={cn(
            "absolute top-full z-30 mt-2 max-h-[75dvh] overflow-y-auto overscroll-contain max-lg:mx-auto max-lg:inset-x-0 max-lg:max-w-full w-[min(92vw,26rem)] rounded-xl border border-border bg-surface p-3 shadow-[var(--shadow-panel,0_16px_40px_rgba(0,0,0,0.45))]",
            align === "right" ? "lg:right-0" : "lg:left-0",
          )}
        >
          <Suspense
            fallback={<p className="px-1 py-6 text-center text-xs text-muted">Loading…</p>}
          >
            {typeof children === "function" ? children(() => {
              setOpen(false);
              triggerRef.current?.focus();
            }) : children}
          </Suspense>
        </div>
      ) : null}
    </div>
  );
}

export function AppHeader({
  downloading,
  onOpenHistory,
  onRedownloadHistory,
  onQueueIds,
  historyReady,
  onReviewSession,
  onOpenShortcuts,
}: AppHeaderProps) {
  const raw = useCookieStore((s) => s.raw);
  const historyCount = useHistoryStore((s) => s.items.length);
  const [guideBrowser, setGuideBrowser] = useState<BrowserTab>("bookmarklet");
  // Recomputed per render from the jar in memory — no network, no polling.
  const status = describeSessionStatus(raw);
  const { tone, Icon } = LEVEL_STYLES[status.level];

  useEffect(() => {
    if (historyReady && historyCount > 0) void loadHistoryList();
  }, [historyReady, historyCount]);

  return (
    <header className="glass-nav sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 px-2 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))] sm:px-6">
      <Wordmark />
      <nav aria-label="Session and library" className="ml-auto flex flex-wrap items-center gap-0.5 sm:gap-1 pointer-coarse:[&_button[aria-expanded]]:min-h-11">
        <button
          type="button"
          onClick={onReviewSession}
          title={status.detail}
          aria-label={`${status.label}. ${status.detail}`}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer hover:bg-elevated/60",
            tone,
          )}
        >
          <Icon className="size-4 shrink-0" />
          <span className="hidden lg:inline">{status.label}</span>
        </button>

        <HeaderMenu
          label={historyReady && historyCount > 0 ? `Library (${historyCount})` : "Library"}
          icon={<Clock className="size-4 shrink-0" />}
          onIntent={historyReady ? () => void loadHistoryList() : undefined}
        >
          {(close) => historyReady ? (
            <HistoryList
              downloading={downloading}
              onOpen={(item) => { close(); onOpenHistory(item); }}
              onRedownload={onRedownloadHistory}
              onQueueIds={onQueueIds && ((ids) => { close(); onQueueIds(ids); })}
            />
          ) : (
            <p className="px-1 py-6 text-center text-xs text-muted">Loading your library…</p>
          )}
        </HeaderMenu>

        <HeaderMenu label="Defaults" icon={<SlidersHorizontal className="size-4 shrink-0" />}>
          <PreferencesPanel />
        </HeaderMenu>

        <HeaderMenu label="Guide" icon={<BookOpen className="size-4 shrink-0" />}>
          <SessionGuide browser={guideBrowser} onBrowser={setGuideBrowser} />
        </HeaderMenu>

        {onOpenShortcuts ? (
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="inline-flex h-9 items-center justify-center rounded-md px-2 font-mono text-xs font-medium text-muted hover:bg-elevated/60 hover:text-fg transition-colors cursor-pointer"
          >
            ?
          </button>
        ) : null}

        <AccountChip />
      </nav>
    </header>
  );
}
