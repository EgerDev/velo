import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import type { ModeTab, ViewMode } from "@/lib/view-mode";

const shortLabels: Partial<Record<ViewMode, string>> = { single: "Single", bulk: "Bulk" };

/** While traveling, the active pill skews like the splice mark in the wordmark. */
export function ModeTabs({
  tabs,
  value,
  onChange,
  attention,
}: {
  tabs: readonly ModeTab[];
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  attention?: ViewMode | null;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const slideTimer = useRef<number | undefined>(undefined);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const [sliding, setSliding] = useState(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const active = list.querySelector<HTMLElement>("[data-active='true']");
      if (!active) return;
      const left = active.offsetLeft;
      const width = active.offsetWidth;
      setPill({ left, width });
      // Keep large-text selections in view without scrolling the page.
      const focusMargin = 4;
      if (left - focusMargin < list.scrollLeft) list.scrollLeft = left - focusMargin;
      else if (left + width + focusMargin > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = left + width + focusMargin - list.clientWidth;
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(list);
    for (const tab of list.querySelectorAll("button")) observer.observe(tab);
    document.fonts?.ready.then(update).catch(() => undefined);
    return () => observer.disconnect();
  }, [value]);

  useEffect(() => () => window.clearTimeout(slideTimer.current), []);

  function select(mode: ViewMode) {
    if (mode !== value) {
      setSliding(true);
      window.clearTimeout(slideTimer.current);
      slideTimer.current = window.setTimeout(() => setSliding(false), 400);
    }
    onChange(mode);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const index = tabs.findIndex((tab) => tab.mode === value);
    let next: ModeTab;
    switch (event.key) {
      case "ArrowLeft": next = tabs[(index + tabs.length - 1) % tabs.length]; break;
      case "ArrowRight": next = tabs[(index + 1) % tabs.length]; break;
      case "Home": next = tabs[0]; break;
      case "End": next = tabs[tabs.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    select(next.mode);
    listRef.current?.querySelector<HTMLElement>(`[data-mode='${next.mode}']`)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Downloader mode"
      ref={listRef}
      onKeyDown={onKeyDown}
      className="relative flex w-full max-w-full items-center overflow-x-auto overscroll-x-contain rounded-2xl border border-border bg-elevated/70 p-[4px] shadow-xs min-[22.5rem]:gap-1 min-[26.25rem]:w-fit"
    >
      {pill ? (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-[4px] z-0 rounded-xl bg-accent shadow-sm transition-[left,width,transform] duration-[var(--motion-medium)] ease-[var(--ease-smooth-out)]",
            sliding && "-skew-x-6 reduced:skew-x-0",
          )}
          style={{ left: pill.left, width: pill.width }}
        />
      ) : null}
      {tabs.map(({ mode, icon: Icon, label }) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            id={`mode-${mode}`}
            type="button"
            role="tab"
            aria-controls="mode-panel"
            aria-selected={active}
            aria-label={attention === mode ? `${label} (update available)` : label}
            tabIndex={active ? 0 : -1}
            data-active={active}
            data-mode={mode}
            onClick={() => select(mode)}
            className={cn(
              "relative z-10 flex min-h-[44px] min-w-[44px] grow shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-1.5 py-1.5 text-xs font-medium transition-colors duration-[var(--motion-medium)] min-[26.25rem]:px-2.5 md:px-3.5",
              tabs.length > 4 && "max-[22.5rem]:px-0.5",
              active ? "text-accent-fg" : "text-muted hover:text-fg",
              active && !pill && "bg-accent",
            )}
          >
            <Icon aria-hidden className="hidden size-3.5 shrink-0 sm:block" />
            {attention === mode && !active ? (
              <span
                aria-hidden
                className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-accent ring-2 ring-elevated"
              />
            ) : null}
            <span className="sm:hidden">{shortLabels[mode] ?? label}</span>
            <span className="hidden sm:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
