import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import type { ModeTab, ViewMode } from "@/lib/view-mode";

const shortLabels: Partial<Record<ViewMode, string>> = { single: "Single", bulk: "Bulk" };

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
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const active = list.querySelector<HTMLElement>("[data-active='true']");
      if (!active) return;
      const left = active.offsetLeft;
      const width = active.offsetWidth;
      setIndicator({ left, width });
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
    onChange(next.mode);
    listRef.current?.querySelector<HTMLElement>(`[data-mode='${next.mode}']`)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Downloader mode"
      ref={listRef}
      onKeyDown={onKeyDown}
      className="relative mx-auto flex w-full max-w-full items-center gap-0.5 overflow-x-auto overscroll-x-contain no-scrollbar sm:w-fit sm:gap-1.5"
    >
      {indicator ? (
        <span
          aria-hidden
          className="absolute bottom-0 h-0.5 bg-accent transition-[left,width] duration-[220ms] ease-[var(--ease-smooth-out)]"
          style={{ left: indicator.left, width: indicator.width }}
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
            onClick={() => onChange(mode)}
            className={cn(
              "relative flex min-h-[46px] min-w-[44px] grow shrink-0 items-center justify-center gap-2 whitespace-nowrap px-1.5 py-1.5 text-xs font-medium tracking-[-0.01em] transition-colors focus-visible:outline-offset-[-3px] sm:px-2.5 sm:text-[0.8125rem] md:px-3.5 md:text-[0.875rem]",
              tabs.length > 4 && "max-sm:px-0.5 sm:max-md:px-1",
              active ? "text-fg [&>svg]:text-accent" : "text-muted hover:text-fg",
              active && !indicator && "shadow-[inset_0_-2px_var(--color-accent)]",
            )}
          >
            <Icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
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
