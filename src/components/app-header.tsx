import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, Clock, ShieldCheck, ShieldAlert, ShieldQuestion, SlidersHorizontal, UserRound } from "lucide-react";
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

/** A disclosure keeps the trigger and its content in the ordinary Tab order. */
function HeaderMenu({
  activePanel,
  setActivePanel,
  label,
  icon,
  children,
  align = "right",
  onIntent,
}: {
  activePanel: string | null;
  setActivePanel: (id: string | null) => void;
  label: string;
  icon: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "left" | "right";
  onIntent?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const open = activePanel === panelId;

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setActivePanel(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // Claim the key so the global Esc shortcut (which fires next, on window)
      // doesn't clear the page underneath the menu.
      event.preventDefault();
      setActivePanel(null);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, setActivePanel]);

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
          setActivePanel(open ? null : panelId);
        }}
        className={cn(
          "inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer",
          open ? "bg-elevated text-fg" : "text-muted hover:bg-elevated/60 hover:text-fg",
        )}
      >
        {icon}
        <span className="hidden lg:inline">{label}</span>
      </button>
      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label={label}
          data-header-panel
          className={cn(
            "absolute top-full z-30 mt-2 max-h-[min(75dvh,calc(100dvh-100%-1rem-env(safe-area-inset-bottom)))] overflow-y-auto overscroll-contain max-lg:mx-auto max-lg:inset-x-0 max-lg:max-w-full w-[min(92vw,26rem)] rounded-xl border border-border bg-surface p-3 shadow-[var(--shadow-panel,0_16px_40px_rgba(0,0,0,0.45))]",
            align === "right" ? "lg:right-0" : "lg:left-0",
          )}
        >
          <Suspense
            fallback={<p className="px-1 py-6 text-center text-xs text-muted">Loading…</p>}
          >
            {typeof children === "function" ? children(() => {
              setActivePanel(null);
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
  const headerRef = useRef<HTMLElement>(null);
  const [activePanel, setActivePanel] = useState<string | null>(null);
  const menuState = { activePanel, setActivePanel };
  const [guideBrowser, setGuideBrowser] = useState<BrowserTab>("bookmarklet");
  // Recomputed per render from the jar in memory — no network, no polling.
  const status = describeSessionStatus(raw);
  const { tone, Icon } = LEVEL_STYLES[status.level];

  useEffect(() => {
    if (historyReady && historyCount > 0) void loadHistoryList();
  }, [historyReady, historyCount]);

  useEffect(() => {
    // The sticky wrapper includes safe-area padding, wrapped controls and Cancel.
    // Reserve its actual height when the browser scrolls a focused control into view.
    const bar = headerRef.current?.parentElement;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingTop;
    const update = () => { root.style.scrollPaddingTop = `${bar.offsetHeight}px`; };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.scrollPaddingTop = previous;
    };
  }, []);

  return (
    <header ref={headerRef} className="glass-nav relative z-30 flex flex-wrap items-center justify-between gap-1 min-[375px]:gap-2 px-2 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))] sm:px-6">
      <Wordmark className="min-h-[44px] items-center" />
      <nav aria-label="Session and library" className="ml-auto flex flex-wrap items-center min-[375px]:gap-0.5 sm:gap-1">
        <button
          type="button"
          onClick={onReviewSession}
          title={status.detail}
          aria-label={`${status.label}. ${status.detail}`}
          className={cn(
            "inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer hover:bg-elevated/60",
            tone,
          )}
        >
          <Icon className="size-4 shrink-0" />
          <span className="hidden lg:inline">{status.label}</span>
        </button>

        <HeaderMenu
          {...menuState}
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

        <HeaderMenu {...menuState} label="Defaults" icon={<SlidersHorizontal className="size-4 shrink-0" />}>
          <PreferencesPanel />
        </HeaderMenu>

        <HeaderMenu {...menuState} label="Guide" icon={<BookOpen className="size-4 shrink-0" />}>
          {(close) => (
            <div className="[&_:is(button,a)]:min-h-[44px] [&_:is(button,a)]:min-w-[44px]">
              {onOpenShortcuts && (
                <button
                  type="button"
                  className="text-sm text-accent min-[375px]:hidden"
                  onClick={() => { close(); onOpenShortcuts(); }}
                >
                  Keyboard shortcuts
                </button>
              )}
              <SessionGuide browser={guideBrowser} onBrowser={setGuideBrowser} />
            </div>
          )}
        </HeaderMenu>

        {onOpenShortcuts ? (
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="hidden min-[375px]:inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-2 font-mono text-xs font-medium text-muted hover:bg-elevated/60 hover:text-fg transition-colors cursor-pointer"
          >
            ?
          </button>
        ) : null}

        <AccountChip mobileMenu={(account) => (
          <HeaderMenu {...menuState} label="Account" icon={<UserRound className="size-4 shrink-0" />}>
            {account}
          </HeaderMenu>
        )} />
      </nav>
    </header>
  );
}
