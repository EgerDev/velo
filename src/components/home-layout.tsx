import type { ReactNode, RefObject } from "react";
import { AppHeader } from "@/components/app-header";
import { LazyCommandPalette } from "@/components/command-palette-loader";
import { DropOverlay } from "@/components/drop-overlay";
import { OfflineBanner } from "@/components/offline-banner";
import { ShortcutsModal } from "@/components/shortcuts-modal";
import { ModeTabs } from "@/components/mode-tabs";
import { GUEST } from "@/lib/guest-copy";
import { cn } from "@/lib/utils";
import type { ModeTab, ViewMode } from "@/lib/view-mode";
import type { HistoryItem } from "@/lib/history-store";

export function HomeLayout(props: {
  hasVideo: boolean;
  downloading: boolean;
  onCancelSave: () => void;
  hydrated: boolean;
  isPending: boolean;
  signedIn: boolean;
  activeMode: ViewMode;
  modeTabs: readonly ModeTab[];
  toolsBehind: boolean;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  onOpenShortcuts: () => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onOpenHistory: (item: HistoryItem) => void;
  onRedownloadHistory: (item: HistoryItem) => void;
  onQueueIds: (videoIds: string[]) => void;
  onDropSingleUrl: (url: string) => void;
  onMode: (mode: ViewMode) => void;
  onReviewSession: () => void;
  children: ReactNode;
}) {
  const showIntro = props.activeMode === "single" && !props.hasVideo;
  return (
    <>
      <OfflineBanner />
      <a
        href="#download"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:text-accent-fg"
      >
        Skip to workspace
      </a>
      <DropOverlay onDropSingleUrl={props.onDropSingleUrl} onDropBulkIds={props.onQueueIds} />
      <ShortcutsModal open={props.shortcutsOpen} onClose={props.onCloseShortcuts} />
      {/* The header sets the row height. Leave the space beside Cancel tappable while scrolling. */}
      <div className="pointer-events-none sticky top-0 z-40 [&>header]:pointer-events-auto">
        <AppHeader
          downloading={props.downloading}
          onOpenHistory={(item) => void props.onOpenHistory(item)}
          onRedownloadHistory={(item) => void props.onRedownloadHistory(item)}
          onQueueIds={props.onQueueIds}
          historyReady={props.hydrated && !props.isPending}
          onReviewSession={props.onReviewSession}
          onOpenShortcuts={props.onOpenShortcuts}
        />
        {props.downloading && (
          <div className="mx-auto flex max-w-3xl justify-end px-4 pt-2 sm:px-6">
            <button
              type="button"
              onClick={props.onCancelSave}
              className="pointer-events-auto min-h-[44px] rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-fg shadow-sm transition-interactive hover:bg-elevated active:scale-[0.97]"
            >
              Cancel download
            </button>
          </div>
        )}
      </div>
      <LazyCommandPalette
        mode={props.activeMode}
        onMode={props.onMode}
        onFocusSearch={() => {
          let tries = 0;
          const focus = () => {
            const input = props.searchInputRef.current;
            if (input) {
              input.focus();
              input.select();
            } else if (tries++ < 5) {
              requestAnimationFrame(focus);
            }
          };
          requestAnimationFrame(focus);
        }}
        onReviewSession={props.onReviewSession}
        onOpenShortcuts={props.onOpenShortcuts}
        onOpenHistory={(item) => void props.onOpenHistory(item)}
        onPasteUrl={props.onDropSingleUrl}
        signedIn={props.signedIn}
        onSignIn={() => {
          window.location.href = "/login";
        }}
      />
      <main
        id="download"
        className={cn("mx-auto w-full max-w-3xl scroll-mt-48 px-4 sm:px-6", showIntro ? "pt-6 sm:pt-12" : "pt-3 sm:pt-4")}
      >
        {showIntro ? (
          <div className="stagger mb-5 max-w-xl sm:mb-7">
            <p className="flex items-center gap-2 font-mono text-xs font-medium uppercase tracking-[var(--tracking-wide)] text-subtle">
              <span aria-hidden className="inline-block h-3 w-[3px] -skew-x-12 rounded-[1px] bg-accent" />
              YouTube downloader
            </p>
            <h1 className="mt-3 font-display text-3xl leading-[var(--leading-display)] tracking-[var(--tracking-display)] text-fg">
              Keep the cut.
            </h1>
            <p className="mt-2 text-base leading-relaxed text-muted">{GUEST.hero}</p>
          </div>
        ) : (
          <h1 className="sr-only">{props.modeTabs.find((tab) => tab.mode === props.activeMode)?.label}</h1>
        )}
        <ModeTabs
          tabs={props.modeTabs}
          value={props.activeMode}
          onChange={props.onMode}
          attention={props.toolsBehind ? "tools" : null}
        />
        <div id="mode-panel" role="tabpanel" aria-labelledby={`mode-${props.activeMode}`}>
          {props.children}
        </div>
      </main>
    </>
  );
}
