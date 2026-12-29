import { TranscriptForm } from "@/components/transcript-form";
import { TranscriptSidebar, TranscriptPrompts } from "@/components/transcript-sidebar";
import { TranscriptReader } from "@/components/transcript-reader";
import type { TranscriptViewProps } from "@/components/transcript-props";

export function TranscriptView(props: TranscriptViewProps) {
  return (
    <div className="w-full space-y-4">
      <TranscriptForm {...props} />
      {props.video ? (
        <>
          <div className={props.video.url ? "grid grid-cols-1 gap-4 lg:grid-cols-12" : undefined}>
            <TranscriptSidebar {...props} />
            {props.cues.length ? (
              <TranscriptReader {...props} />
            ) : !props.loading && !props.loadingTranscript && !props.error ? (
              <p role="status" className="lg:col-span-7 text-sm text-muted">No cues in this track.</p>
            ) : null}
          </div>
          {props.cues.length > 0 && <TranscriptPrompts {...props} />}
        </>
      ) : null}
    </div>
  );
}
