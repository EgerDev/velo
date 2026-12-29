import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Search, X } from "lucide-react";

const GROUPS = [
  {
    title: "Navigation",
    items: [
      { keys: ["⌘", "K"], desc: "Open Command Palette (theme, palettes, playlists, favorites)" },
      { keys: ["/"], desc: "Focus YouTube link / search bar" },
      { keys: ["1"], desc: "Switch to Single Video downloader" },
      { keys: ["2"], desc: "Switch to Bulk & Playlists queue" },
      { keys: ["3"], desc: "Switch to Transcript Studio" },
      { keys: ["4"], desc: "Switch to Channel Watch" },
    ],
  },
  {
    title: "Single Video, Clips & Audio",
    items: [
      { keys: ["⌘", "↵"], desc: "Start download for current preset" },
      { keys: ["V"], desc: "Select Video subtab" },
      { keys: ["A"], desc: "Select Audio Studio subtab" },
      { keys: ["T"], desc: "Select Transcript subtab" },
      { keys: ["Esc"], desc: "Close overlay / clear resolved video" },
    ],
  },
  {
    title: "Bulk Queue, Transcripts & Workspace",
    items: [
      { keys: ["Shift", "Click"], desc: "Select range of queue rows" },
      { keys: ["Drop"], desc: "Drop any YouTube link or .txt/.csv/.json file anywhere" },
      { keys: ["?"], desc: "Toggle this searchable shortcuts cheat sheet" },
    ],
  },
];

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");

  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    const trigger = document.activeElement;
    node.showModal();
    if (window.matchMedia("(pointer: fine)").matches) node.querySelector("input")?.focus();
    return () => {
      node.close();
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return GROUPS;
    return GROUPS.map((g) => ({
      ...g,
      items: g.items.filter(
        (it) =>
          it.desc.toLowerCase().includes(q) ||
          g.title.toLowerCase().includes(q) ||
          it.keys.some((k) => k.toLowerCase().includes(q)),
      ),
    })).filter((g) => g.items.length > 0);
  }, [query]);

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
      aria-label="Keyboard shortcuts"
      className="m-auto max-h-[90dvh] w-[min(92vw,32rem)] overflow-y-auto overscroll-contain rounded-2xl bg-transparent text-fg backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-border bg-surface p-5 shadow-2xl space-y-4">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="size-4 text-accent" />
            <h2 className="font-display text-xl tracking-[var(--tracking-tight)] text-fg">
              Keyboard shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts"
            className="grid size-11 shrink-0 place-items-center rounded-md text-subtle hover:bg-elevated hover:text-fg cursor-pointer"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-subtle" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter shortcuts by key or action…"
            aria-label="Search keyboard shortcuts"
            className="h-11 w-full rounded-lg border border-border bg-elevated pl-8 pr-3 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>

        <div className="space-y-4 max-h-[60dvh] overflow-y-auto pr-1">
          {filteredGroups.map((group) => (
            <div key={group.title} className="space-y-1.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">{group.title}</p>
              <div className="divide-y divide-border/50 rounded-xl border border-border/70 bg-elevated/40">
                {group.items.map((item) => (
                  <div key={item.desc} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <span className="text-fg">{item.desc}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {filteredGroups.length === 0 ? (
            <p className="py-6 text-center text-xs text-subtle">No shortcuts match “{query}”.</p>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
