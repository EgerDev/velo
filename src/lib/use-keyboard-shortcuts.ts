import { useEffect } from "react";

export type ShortcutHandlers = {
  onFocusSearch?: () => void;
  onDownload?: () => void;
  onSwitchMode?: (mode: "single" | "bulk" | "transcript" | "watch") => void;
  onSelectTab?: (tab: "video" | "audio" | "transcript") => void;
  onToggleHelp?: () => void;
  onClear?: () => void;
};

export function claimPaletteShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      event.key.toLowerCase() !== "k" || (!event.metaKey && !event.ctrlKey)) return false;
  // Keep repeats out of browser shortcuts and the palette's own key navigation.
  event.preventDefault();
  return !event.repeat;
}

/**
 * Global Keyboard Navigation Hook for Velo
 */
export function useKeyboardShortcuts(handlers: ShortcutHandlers, enabled = true) {
  useEffect(() => {
    if (!enabled) return;

    function handleKeyDown(e: KeyboardEvent) {
      // A held Escape must not clear the page after the first press dismisses
      // a panel or blurs a field. Leave composed text and claimed keys alone.
      if (e.defaultPrevented || e.repeat || e.isComposing) return;

      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.getAttribute?.("role") === "textbox");

      // 1. Esc: Clear / Escape (if typing, blur input first)
      if (e.key === "Escape") {
        if (isInput) {
          target?.blur();
          return;
        }
        handlers.onClear?.();
        return;
      }

      const choice = target?.matches?.('input[type="radio"], input[type="checkbox"]');
      if ((isInput && !choice) ||
          target?.closest?.('[contenteditable]:not([contenteditable="false"]), [role="textbox"]') ||
          document.querySelector('[data-header-panel], dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"], [role="alertdialog"]')) return;

      // 2. '/' (when not typing) focuses search; Cmd+K belongs to the command palette.
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handlers.onFocusSearch?.();
        return;
      }

      // 3. Cmd+Enter / Ctrl+Enter: Trigger Download
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (e.altKey || e.shiftKey) return;
        e.preventDefault();
        handlers.onDownload?.();
        return;
      }

      // The single-key shortcuts below own a bare keypress only. With a modifier
      // held they belong to the browser (Cmd/Ctrl+1/2/3 switch tabs, Cmd+A is
      // select-all) — never preventDefault or fire our handler on those.
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // 4. '1', '2', '3' for View Mode
      if (e.key === "1") {
        e.preventDefault();
        handlers.onSwitchMode?.("single");
        return;
      }
      if (e.key === "2") {
        e.preventDefault();
        handlers.onSwitchMode?.("bulk");
        return;
      }
      if (e.key === "3") {
        e.preventDefault();
        handlers.onSwitchMode?.("transcript");
        return;
      }
      if (e.key === "4") {
        e.preventDefault();
        handlers.onSwitchMode?.("watch");
        return;
      }

      // 5. 'v', 'a', 't' for subtabs
      if (e.key === "v" || e.key === "V") {
        handlers.onSelectTab?.("video");
        return;
      }
      if (e.key === "a" || e.key === "A") {
        handlers.onSelectTab?.("audio");
        return;
      }
      if (e.key === "t" || e.key === "T") {
        handlers.onSelectTab?.("transcript");
        return;
      }

      // 6. '?' for Help Cheat Sheet
      if (e.key === "?") {
        e.preventDefault();
        handlers.onToggleHelp?.();
        return;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handlers, enabled]);
}
