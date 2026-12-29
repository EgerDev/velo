import { useId, useLayoutEffect, useRef } from "react";
import { ChevronDown, Copy, Download, FileCode, FileSpreadsheet, FileText, Link2, ListMusic, Terminal } from "lucide-react";
import { BATCH_LINK_LIMIT } from "@/lib/bulk-tools";
import { Button } from "@/components/ui/button";

export function BulkExportMenu(props: {
  open: boolean;
  selected: number;
  setOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  onScript: () => void;
  onPowerShell: () => void;
  onShareLink: () => void;
  onUrls: () => void;
  onJson: () => void;
  onM3u8: () => void;
  onCsv: () => void;
}) {
  const { open, setOpen, selected } = props;
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    const toolbar = trigger?.parentElement;
    if (!open || !trigger || !panel || !toolbar) return;

    // The top layer escapes the queue's backdrop filter. Older browsers
    // without popovers get the same buttons inline in the wrapping toolbar.
    const viewport = window.visualViewport;
    const position = () => {
      if (typeof panel.showPopover !== "function") return;
      const rect = trigger.getBoundingClientRect();
      const bounds = toolbar.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      const left = Math.max(bounds.left, x + 8);
      const right = Math.min(bounds.right, x + (viewport?.width ?? window.innerWidth) - 8);
      const top = y + 8;
      const bottom = y + (viewport?.height ?? window.innerHeight) - 8;
      if (rect.bottom < top || rect.top > bottom || right <= left) {
        setOpen(false);
        return;
      }
      const above = rect.top - top - 4;
      const below = bottom - rect.bottom - 4;
      panel.style.maxWidth = `${right - left}px`;
      const flip = below < panel.scrollHeight + 2 && above > below;
      panel.style.maxHeight = `${flip ? above : below}px`;
      panel.style.left = `${Math.max(left, Math.min(rect.left, right - panel.offsetWidth))}px`;
      panel.style.top = `${flip ? rect.top - 4 - panel.offsetHeight : rect.bottom + 4}px`;
    };

    const dismissOutside = (event: Event) => {
      const target = event.target as Node;
      if (!trigger.contains(target) && !panel.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.focus();
    };

    if (typeof panel.showPopover === "function") {
      panel.popover = "manual";
      panel.showPopover();
    }
    position();
    panel.querySelector("button")?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
    observer?.observe(toolbar);
    window.addEventListener("scroll", position);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("click", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("scroll", position);
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("click", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, setOpen]);

  const actions = [
    { icon: FileCode, label: "yt-dlp Bash Script", hint: "Runs anti-throttle batch locally", run: props.onScript },
    { icon: Terminal, label: "Download PowerShell .PS1", hint: "Windows native yt-dlp script", run: props.onPowerShell },
    {
      icon: Link2,
      label: "Copy Shareable Batch Link",
      hint: selected > BATCH_LINK_LIMIT
        ? `First ${BATCH_LINK_LIMIT} of ${selected} selected. Use JSON for all.`
        : `${selected} selected video${selected === 1 ? "" : "s"}`,
      disabled: !selected,
      run: props.onShareLink,
    },
    { icon: FileText, label: "Clean URL List", hint: "For IDM, JDownloader, aria2", run: props.onUrls },
    { icon: Copy, label: "JSON Metadata", hint: "Full queue manifest", run: props.onJson },
    { icon: ListMusic, label: "Download .M3U8 Playlist", hint: "Open queue in VLC / mpv", run: props.onM3u8 },
    { icon: FileSpreadsheet, label: "Download .CSV Manifest", hint: "Spreadsheets & archive logs", run: props.onCsv },
  ];

  return (
    <>
      <Button
        ref={triggerRef}
        size="sm"
        variant="outline"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="gap-1.5 text-xs h-auto min-h-8 py-1"
      >
        <Download className="size-3.5" />
        Export Queue
        <ChevronDown className="size-3 text-subtle" />
      </Button>
      {open ? (
        <div
          id={id}
          ref={panelRef}
          role="group"
          aria-label="Queue export formats"
          className="inset-auto m-0 w-64 max-w-full overflow-y-auto overscroll-contain rounded-xl border border-border bg-elevated p-1.5 shadow-xl text-xs"
        >
          {actions.map(({ icon: Icon, label, hint, disabled, run }) => (
            <button
              key={label}
              type="button"
              disabled={disabled}
              onClick={() => {
                run();
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className="w-full text-left flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-accent/15 focus-visible:bg-accent/15 active:bg-accent/20 disabled:opacity-50 transition-colors"
            >
              <Icon className="size-4 text-accent shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="block font-medium text-fg">{label}</span>
                <span className="block text-[10px] text-muted">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
