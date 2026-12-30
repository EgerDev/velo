import { lazy, Suspense, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { ViewMode } from "@/lib/view-mode";
import type { ToolCheck } from "@/lib/tool-updates";

const BulkDownloader = lazy(() =>
  import("@/components/bulk-downloader").then((m) => ({ default: m.BulkDownloader })),
);
const TranscriptStudio = lazy(() =>
  import("@/components/transcript-studio").then((m) => ({ default: m.TranscriptStudio })),
);
const WatchPanel = lazy(() => import("@/components/watch-panel").then((m) => ({ default: m.WatchPanel })));
const ToolsPanel = lazy(() => import("@/components/tools-panel").then((m) => ({ default: m.ToolsPanel })));

// The parent workspace is keyed by account. Preserve in-flight operator
// actions across mode changes without loading Tools before its first visit.
export function HomeTools({ visible, owner, onStatus }: {
  visible: boolean;
  owner: string;
  onStatus: (check: ToolCheck) => void;
}) {
  const [visited, setVisited] = useState(false);
  if (!visible && !visited) return null;
  if (!visited) setVisited(true);
  return (
    <div hidden={!visible} className="mt-4">
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-2xl" />}>
        <ToolsPanel key={owner} owner={owner} active={visible} onStatus={onStatus} />
      </Suspense>
    </div>
  );
}

export function HomeModes(props: {
  publicQueue: import("./public-queue").QueueState;
  mode: Exclude<ViewMode, "tools" | "single">;
  url: string;
  preferredLang: string | null;
  batch?: { id: number; ids: string[] };
  onEnqueued: (id: number, accepted: number) => void;
  signedIn: boolean;
  accountScopeReady?: boolean;
  expectedOwnerId?: string;
  onOpenVideo: (url: string) => void;
  onQueueIds?: (videoIds: string[]) => void;
}) {
  const open = (singleUrl: string) => props.onOpenVideo(singleUrl);
  return (
    <div className="mt-4">
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-2xl" />}>
        {props.mode === "transcript" ? (
          <TranscriptStudio
            initialUrl={props.url}
            signedIn={props.signedIn}
            preferredLang={props.preferredLang}
            onOpenInDownloader={open}
          />
        ) : props.mode === "bulk" ? (
          <BulkDownloader
            publicQueue={props.publicQueue}
            initialIds={props.batch?.ids}
            enqueueId={props.batch?.id}
            onEnqueued={props.onEnqueued}
            signedIn={props.signedIn}
            accountScopeReady={props.accountScopeReady}
            expectedOwnerId={props.expectedOwnerId}
            onSelectSingleVideo={open}
          />
        ) : (
          <WatchPanel onSelectVideo={open} onQueueIds={props.onQueueIds} />
        )}
      </Suspense>
    </div>
  );
}
