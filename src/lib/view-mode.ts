import { Bell, FileText, Film, ListPlus, RefreshCw } from "lucide-react";

/** Top-level modes of the home page, shared so the segmented control,
 * the command palette, and deep-link handling all agree on the same union. */
export type ViewMode = "single" | "bulk" | "transcript" | "watch" | "tools";

export const MODE_TABS = [
  { mode: "single", icon: Film, label: "Single video" },
  { mode: "bulk", icon: ListPlus, label: "Bulk & playlists" },
  { mode: "transcript", icon: FileText, label: "Transcript" },
  { mode: "watch", icon: Bell, label: "Channels" },
  { mode: "tools", icon: RefreshCw, label: "Tools" },
] as const;

export type ModeTab = (typeof MODE_TABS)[number];
