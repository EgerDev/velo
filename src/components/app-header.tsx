import { PublicHistory } from "./public-media-panel";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BookOpen, ChevronDown, Clock, Heart, History, Keyboard, Menu, ShieldCheck, ShieldAlert, ShieldQuestion, SlidersHorizontal, UserRound } from "lucide-react";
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
const loadPreferences = () => import("@/components/preferences-panel");
const ThemeChoices = lazy(() => loadPreferences().then((module) => ({ default: module.ThemeChoices })));
const PreferencesPanel = lazy(() => loadPreferences().then((module) => ({ default: module.PreferencesPanel })));
const SessionGuide = lazy(() =>
  import("@/components/session-guide").then((module) => ({ default: module.SessionGuide })),
);

type AppHeaderProps = {
  landing: boolean;
  onOpenPublic?: (url: string) => void;
  onOpenPlaylist?: (url: string) => void;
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
  showLabel = false,
  onIntent,
}: {
  activePanel: string | null;
  setActivePanel: (id: string | null) => void;
  label: string;
  icon: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  showLabel?: boolean;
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
          "inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-full px-2.5 text-sm transition-colors cursor-pointer",
          open ? "bg-elevated text-fg" : "text-fg hover:bg-fg/10",
        )}
      >
        {icon}
        {showLabel && <span className="hidden sm:inline">{label}</span>}
      </button>
      {open ? (
        <div
          id={panelId}
          role="region"
          aria-label={label}
          data-header-panel
          className="absolute top-full lg:right-0 z-30 mt-2 max-h-[min(75dvh,calc(100dvh-100%-1rem-env(safe-area-inset-bottom)))] overflow-y-auto overscroll-contain max-lg:mx-auto max-lg:inset-x-0 max-lg:max-w-full w-[min(92vw,26rem)] rounded-xl border border-border bg-surface p-3 shadow-[var(--shadow-panel,0_16px_40px_rgba(0,0,0,0.45))]"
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

const menuRow = "flex w-full min-h-[44px] items-center gap-3 px-3 text-sm text-fg rounded-md hover:bg-elevated transition-colors";

function MenuSection({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className={menuRow} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}>
        {icon}
        {label}
        <ChevronDown aria-hidden className={cn("ml-auto size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div id={id} className="py-3">
          <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>{children}</Suspense>
        </div>
      )}
    </>
  );
}

export function AppHeader({
  landing,
  onOpenPublic,
  onOpenPlaylist,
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
    <header ref={headerRef} className={cn(
      "relative z-30 flex items-center justify-between gap-1",
      landing ? "dusk-header" : "glass-nav px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] sm:px-6",
    )}>
      <Wordmark className="min-h-[44px] items-center" />
      <nav aria-label="Session and library" className="ml-auto flex items-center gap-1 sm:gap-3">
        <HeaderMenu
          {...menuState}
          label={historyReady && historyCount > 0 ? `Library (${historyCount})` : "Library"}
          showLabel
          icon={<History className="size-[18px] shrink-0" />}
          onIntent={historyReady ? () => void loadHistoryList() : undefined}
        >
          {(close) => historyReady ? (
            <>
              {onOpenPlaylist && (
                <div className="mb-2 flex flex-wrap gap-1">
                  <button type="button" className={cn(menuRow, "w-auto grow gap-1.5 px-2")}
                    onClick={() => { close(); onOpenPlaylist("https://www.youtube.com/playlist?list=WL"); }}>
                    <Clock className="size-4 text-accent" />
                    Watch Later
                  </button>
                  <button type="button" className={cn(menuRow, "w-auto grow gap-1.5 px-2")}
                    onClick={() => { close(); onOpenPlaylist("https://www.youtube.com/playlist?list=LL"); }}>
                    <Heart className="size-4 text-accent" />
                    Liked Videos
                  </button>
                </div>
              )}
              {onOpenPublic && <PublicHistory open={url => { close(); onOpenPublic(url); }} />}
              <HistoryList
                downloading={downloading}
                onOpen={(item) => { close(); onOpenHistory(item); }}
                onRedownload={onRedownloadHistory}
                onQueueIds={onQueueIds && ((ids) => { close(); onQueueIds(ids); })}
              />
            </>
          ) : (
            <p className="px-1 py-6 text-center text-xs text-muted">Loading your library…</p>
          )}
        </HeaderMenu>

        <AccountChip mobileMenu={(account) => (
          <HeaderMenu {...menuState} label="Account" icon={<UserRound className="size-4 shrink-0" />}>
            {account}
          </HeaderMenu>
        )} />

        <HeaderMenu {...menuState} label="Menu" onIntent={() => void loadPreferences()} icon={
          <>
            <Menu className="size-5" />
            {["expired", "expiring", "unusable"].includes(status.level) && (
              <span className={cn("absolute ml-5 mb-5 size-2 rounded-full bg-current", tone)} aria-label={status.label} />
            )}
          </>
        }>
          {(close) => (
            <>
              <div className="mb-2 border-b border-border p-1 pb-4"><ThemeChoices /></div>
              <MenuSection label="Defaults" icon={<SlidersHorizontal className="size-4" />}>
                <PreferencesPanel />
              </MenuSection>
              <button type="button" className={menuRow} onClick={() => { close(); onReviewSession(); }}
                title={status.detail} aria-label={`YouTube session. ${status.label}. ${status.detail}`}>
                <Icon className={cn("size-4 shrink-0", tone)} />
                YouTube session
                <span className={cn("ml-auto text-xs", tone)}>{status.label}</span>
              </button>
              <MenuSection label="Guide" icon={<BookOpen className="size-4" />}>
                <div className="[&_:is(button,a)]:min-h-[44px] [&_:is(button,a)]:min-w-[44px]">
                  <SessionGuide browser={guideBrowser} onBrowser={setGuideBrowser} />
                </div>
              </MenuSection>
              {onOpenShortcuts && (
                <button type="button" className={menuRow} onClick={() => { close(); onOpenShortcuts(); }}>
                  <Keyboard className="size-4" />
                  Keyboard shortcuts
                  <kbd className="ml-auto text-muted" aria-hidden>?</kbd>
                </button>
              )}
            </>
          )}
        </HeaderMenu>
      </nav>
    </header>
  );
}
