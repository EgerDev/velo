import { workspaceScope } from "@/lib/workspace-owner";
import { Command } from "cmdk";
import {
  Bell,
  ClipboardPaste,
  Clock,
  FileText,
  Film,
  Heart,
  Keyboard,
  Link2,
  ListPlus,
  LogIn,
  Monitor,
  Moon,
  Mountain,
  Palette,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Sun,
  Type,
} from "lucide-react";
import type { ViewMode } from "@/lib/view-mode";
import { usePreferencesStore, type AccentPalette } from "@/lib/preferences-store";
import { historyItemKey, useHistoryStore, type HistoryItem } from "@/lib/history-store";
import { useCollectionsStore } from "@/lib/collections-store";
import { toast } from "@/lib/lazy-toast";

/**
 * ⌘K command palette. Drives fast keyboard navigation across modes,
 * appearance/density preferences, clipboard paste, shortcuts, and recent saves.
 */

type Action = {
  id: string;
  label: string;
  hint?: string;
  keywords?: string[];
  icon: typeof Film;
  run: () => void;
};

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: ViewMode;
  onMode: (mode: ViewMode) => void;
  onFocusSearch: () => void;
  onReviewSession: () => void;
  onOpenShortcuts?: () => void;
  onOpenHistory?: (item: HistoryItem) => void;
  onPasteUrl?: (url: string) => void;
  signedIn: boolean;
  onSignIn: () => void;
};

const MODE_META: Record<ViewMode, { label: string; icon: typeof Film; hint: string }> = {
  single: { label: "Single video", icon: Film, hint: "Resolve one link" },
  bulk: { label: "Bulk & playlists", icon: ListPlus, hint: "Queue many at once" },
  transcript: { label: "Transcript", icon: FileText, hint: "Captions, exports & prompts" },
  watch: { label: "Channels", icon: Bell, hint: "Follow channel feeds" },
  tools: { label: "Tools", icon: RefreshCw, hint: "Extractor versions" },
};

const MODE_ORDER: ViewMode[] = ["single", "bulk", "transcript", "watch", "tools"];

export function CommandPalette({
  open,
  onOpenChange,
  mode,
  onMode,
  onFocusSearch,
  onReviewSession,
  onOpenShortcuts,
  onOpenHistory,
  onPasteUrl,
  signedIn,
  onSignIn,
}: CommandPaletteProps) {
  const theme = usePreferencesStore((s) => s.theme);
  const density = usePreferencesStore((s) => s.density);
  const accentPalette = usePreferencesStore((s) => s.accentPalette);
  const fontScale = usePreferencesStore((s) => s.fontScale);
  const updatePrefs = usePreferencesStore((s) => s.update);
  const recentHistory = useHistoryStore((s) => s.items).slice(0, 5);
  const favorites =
    useCollectionsStore((s) => s.collections.find((c) => c.id === "favorites")?.items ?? []).slice(0, 4);

  const act = (run: () => void) => () => {
    onOpenChange(false);
    setTimeout(run, 0);
  };

  // Tools needs a session (its server fn is auth-gated) — don't offer it to guests.
  const modeActions: Action[] = MODE_ORDER.filter((m) => m !== mode && (m !== "tools" || signedIn)).map((m) => ({
    id: `mode-${m}`,
    label: `Go to ${MODE_META[m].label}`,
    hint: MODE_META[m].hint,
    keywords: [m, MODE_META[m].label],
    icon: MODE_META[m].icon,
    run: () => onMode(m),
  }));

  const generalActions: Action[] = [
    {
      id: "focus-search",
      label: "Paste a link & fetch",
      hint: "Jump to the link field",
      keywords: ["url", "video", "download", "search", "paste"],
      icon: mode === "single" ? Search : Link2,
      run: () => {
        if (mode !== "single") onMode("single");
        onFocusSearch();
      },
    },
    ...(onPasteUrl
      ? [
          {
            id: "paste-clipboard",
            label: "Paste clipboard URL & fetch",
            hint: "Read link from clipboard",
            keywords: ["clipboard", "paste", "fetch", "url"],
            icon: ClipboardPaste,
            run: async () => {
              const owner = workspaceScope();
              let text;
              try {
                text = await navigator.clipboard.readText();
              } catch {
                if (owner !== workspaceScope()) return;
                toast.error("Clipboard unavailable. Paste into the link field instead.");
                onFocusSearch();
                return;
              }
              if (owner !== workspaceScope()) return;
              const trimmed = text.trim();
              if (!trimmed) toast.info("Clipboard is empty.");
              else onPasteUrl(trimmed);
            },
          } as Action,
        ]
      : []),
    ...(onOpenShortcuts
      ? [
          {
            id: "shortcuts",
            label: "Keyboard shortcuts",
            hint: "Press ? anytime",
            keywords: ["help", "keys", "hotkeys", "cheat"],
            icon: Keyboard,
            run: onOpenShortcuts,
          } as Action,
        ]
      : []),
    {
      id: "review-session",
      label: "Review YouTube session",
      hint: "Cookie status & import",
      keywords: ["cookies", "session", "sign-in", "login", "account"],
      icon: ShieldCheck,
      run: onReviewSession,
    },
    ...(signedIn && onPasteUrl
      ? [
          {
            id: "open-watch-later",
            label: "Open Watch Later playlist (WL)",
            hint: "Signed-in YouTube feed",
            keywords: ["watch later", "wl", "playlist"],
            icon: Clock,
            run: () => onPasteUrl("https://www.youtube.com/playlist?list=WL"),
          } as Action,
          {
            id: "open-liked-videos",
            label: "Open Liked Videos playlist (LL)",
            hint: "Signed-in YouTube feed",
            keywords: ["liked", "ll", "playlist", "favorites"],
            icon: Heart,
            run: () => onPasteUrl("https://www.youtube.com/playlist?list=LL"),
          } as Action,
        ]
      : []),
    ...(signedIn
      ? []
      : [
          {
            id: "sign-in",
            label: "Sign in to Velo",
            hint: "Higher caps & account-scoped storage",
            keywords: ["account", "login", "auth"],
            icon: LogIn,
            run: onSignIn,
          } as Action,
        ]),
  ];

  const appearanceActions: Action[] = [
    {
      id: "theme-dark",
      label: "Theme: Dusk",
      hint: theme === "dark" ? "Active" : "Solid dark background",
      keywords: ["theme", "dark", "appearance", "color"],
      icon: Moon,
      run: () => updatePrefs({ theme: "dark" }),
    },
    {
      id: "theme-landscape",
      label: "Theme: Dusk Landscape",
      hint: theme === "landscape" ? "Active" : "Mountain background",
      keywords: ["theme", "dark", "landscape", "mountains", "photo", "background"],
      icon: Mountain,
      run: () => updatePrefs({ theme: "landscape" }),
    },
    {
      id: "theme-light",
      label: "Theme: Light",
      hint: theme === "light" ? "Active" : "Warm paper",
      keywords: ["theme", "light", "appearance", "day"],
      icon: Sun,
      run: () => updatePrefs({ theme: "light" }),
    },
    {
      id: "theme-system",
      label: "Theme: System",
      hint: theme === "system" ? "Active" : "Match OS preference",
      keywords: ["theme", "system", "auto", "os"],
      icon: Monitor,
      run: () => updatePrefs({ theme: "system" }),
    },
    {
      id: "toggle-density",
      label: density === "compact" ? "Switch to Comfortable density" : "Switch to Compact density",
      hint: `Currently ${density}`,
      keywords: ["density", "compact", "comfortable", "spacing", "layout"],
      icon: SlidersHorizontal,
      run: () => updatePrefs({ density: density === "compact" ? "comfortable" : "compact" }),
    },
    {
      id: "cycle-font-scale",
      label: `Cycle text scale (currently ${fontScale === "sm" ? "94%" : fontScale === "lg" ? "106%" : "100%"})`,
      hint: "94% / 100% / 106%",
      keywords: ["font", "text", "size", "scale", "zoom"],
      icon: Type,
      run: () =>
        updatePrefs({
          fontScale: fontScale === "sm" ? "md" : fontScale === "md" ? "lg" : "sm",
        }),
    },
    ...(["amber", "crimson", "emerald", "cobalt", "violet"] as AccentPalette[]).map(
      (palette): Action => ({
        id: `accent-${palette}`,
        label: `Accent palette: ${palette[0].toUpperCase()}${palette.slice(1)}`,
        hint: accentPalette === palette ? "Active" : "Switch accent color",
        keywords: ["accent", "color", "palette", palette],
        icon: Palette,
        run: () => updatePrefs({ accentPalette: palette }),
      }),
    ),
  ];

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Command menu"
      className="velo-cmdk"
      overlayClassName="velo-cmdk-overlay"
      contentClassName="velo-cmdk-content"
    >
      <Command.Input placeholder="Search commands, theme, or recent videos…" className="velo-cmdk-input" />
      <Command.List className="velo-cmdk-list">
        <Command.Empty className="velo-cmdk-empty">No matching command.</Command.Empty>
        <Command.Group heading="Switch mode" className="velo-cmdk-group">
          {modeActions.map((action) => (
            <CommandRow key={action.id} action={action} onRun={act(action.run)} />
          ))}
        </Command.Group>
        <Command.Group heading="Actions" className="velo-cmdk-group">
          {generalActions.map((action) => (
            <CommandRow key={action.id} action={action} onRun={act(action.run)} />
          ))}
        </Command.Group>
        <Command.Group heading="Appearance & layout" className="velo-cmdk-group">
          {appearanceActions.map((action) => (
            <CommandRow key={action.id} action={action} onRun={act(action.run)} />
          ))}
        </Command.Group>
        {favorites.length > 0 && onPasteUrl ? (
          <Command.Group heading="Starred favorites" className="velo-cmdk-group">
            {favorites.map((fav) => (
              <CommandRow
                key={`fav-${fav.id}`}
                action={{
                  id: `fav-${fav.id}`,
                  label: fav.title,
                  hint: fav.author,
                  keywords: ["favorite", "star", "collection", fav.author],
                  icon: Star,
                  run: () => onPasteUrl(fav.url),
                }}
                onRun={act(() => onPasteUrl(fav.url))}
              />
            ))}
          </Command.Group>
        ) : null}
        {recentHistory.length > 0 && onOpenHistory ? (
          <Command.Group heading="Recent saves" className="velo-cmdk-group">
            {recentHistory.map((item) => (
              <CommandRow
                key={`recent-${historyItemKey(item)}-${item.downloadedAt}`}
                action={{
                  id: `recent-${historyItemKey(item)}`,
                  label: item.clip ? `${item.title} (${item.clip.start}–${item.clip.end}s)` : item.title,
                  hint: item.author,
                  keywords: ["history", "recent", item.author, item.lastPreset],
                  icon: Clock,
                  run: () => onOpenHistory(item),
                }}
                onRun={act(() => onOpenHistory(item))}
              />
            ))}
          </Command.Group>
        ) : null}
      </Command.List>
      <div className="velo-cmdk-footer">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> to navigate
        </span>
        <span>
          <kbd>↵</kbd> to run · <kbd>esc</kbd> to close
        </span>
      </div>
    </Command.Dialog>
  );
}

function CommandRow({ action, onRun }: { action: Action; onRun: () => void }) {
  const Icon = action.icon;
  return (
    <Command.Item
      value={`${action.label} ${(action.keywords ?? []).join(" ")}`}
      onSelect={onRun}
      className="velo-cmdk-item"
    >
      <Icon className="size-4 shrink-0 text-muted" aria-hidden />
      <span className="velo-cmdk-item-label">{action.label}</span>
      {action.hint ? <span className="velo-cmdk-item-hint">{action.hint}</span> : null}
    </Command.Item>
  );
}
