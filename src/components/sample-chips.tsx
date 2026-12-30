import { useId, useState } from "react";
import { ChevronDown, Film } from "lucide-react";
import { parseVideoId } from "@/lib/youtube";
import { cn } from "@/lib/utils";

export type SampleChip = {
  label: string;
  /** Mono capability hint shown under the label, e.g. "2160p60 · HDR" */
  tag: string;
  query: string;
};

type SampleChipRowProps = {
  samples: readonly SampleChip[];
  onPick: (sample: SampleChip) => void;
  className?: string;
};

/**
 * A shelf of real sample videos: thumbnail, label, and a mono tag naming the
 * capability each one demonstrates. Hover slides in the gold splice mark.
 */
export function SampleChipRow({ samples, onPick, className }: SampleChipRowProps) {
  return (
    <div
      className={cn(
        "stagger mt-4 flex items-center gap-2 overflow-x-auto pb-1 pt-0.5 no-scrollbar flex-nowrap",
        className,
      )}
    >
      <span className="mr-1 flex shrink-0 items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-subtle">
        <span aria-hidden className="inline-block h-3 w-[3px] -skew-x-12 rounded-[1px] bg-accent" />
        Try
      </span>
      {samples.map((sample) => {
        const id = parseVideoId(sample.query);
        return (
          <button
            key={sample.label}
            type="button"
            onClick={() => onPick(sample)}
            className="group flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-border/80 bg-elevated/60 p-1 pr-3 text-left shadow-xs transition-interactive hover:border-accent/40 hover:bg-elevated active:scale-95"
          >
            {id ? (
              <span className="relative grid h-7 w-12 shrink-0 place-items-center rounded-lg bg-surface text-subtle [&:has(img:not([hidden]))_svg]:invisible">
                <Film aria-hidden className="size-4" />
                <img
                  onError={(event) => { event.currentTarget.hidden = true; }}
                  // 120x90 (~3 KB) is plenty for a 48x28 chip even at 2x DPR;
                  // mqdefault (320x180, ~11 KB) was 4x the bytes on first paint.
                  src={`https://i.ytimg.com/vi/${id}/default.jpg`}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 h-7 w-12 rounded-lg object-cover opacity-80 transition-opacity duration-[var(--motion-quick)] group-hover:opacity-100"
                />
                <span
                  aria-hidden
                  className="absolute -left-0.5 bottom-1 h-3 w-[3px] -skew-x-12 translate-y-1 rounded-[1px] bg-accent opacity-0 transition-interactive duration-[var(--motion-quick)] group-hover:translate-y-0 group-hover:opacity-100"
                />
              </span>
            ) : (
              <span
                aria-hidden
                className="h-3 w-[3px] shrink-0 -skew-x-12 translate-y-1 rounded-[1px] bg-accent opacity-0 transition-interactive duration-[var(--motion-quick)] group-hover:translate-y-0 group-hover:opacity-100"
              />
            )}
            <span className="flex flex-col">
              <span className="whitespace-nowrap text-[11px] font-medium leading-4 text-muted transition-colors duration-[var(--motion-quick)] group-hover:text-fg">
                {sample.label}
              </span>
              <span className="whitespace-nowrap font-mono text-[10px] leading-4 text-subtle">{sample.tag}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function SamplePicker({ samples, onPick }: SampleChipRowProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="w-full">
      <button
        type="button"
        className="sample-toggle mx-auto flex min-h-11 items-center gap-2 rounded-full px-3 text-sm text-muted transition-colors hover:text-fg"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden className="sample-fan mr-1 flex">
          {[1, 3, 0].map((index) => {
            const videoId = samples[index] && parseVideoId(samples[index].query);
            return videoId && (
              <span key={videoId} className="relative grid h-[25px] w-[34px] place-items-center overflow-hidden rounded-[5px] border border-fg/70 bg-elevated shadow-md">
                <Film className="size-3" />
                <img
                  alt="" width="34" height="25"
                  className="absolute inset-0 size-full object-cover"
                  src={`https://i.ytimg.com/vi/${videoId}/default.jpg`}
                  onError={(event) => { event.currentTarget.hidden = true; }}
                />
              </span>
            );
          })}
        </span>
        {open ? "Hide samples" : "Try a sample"}
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      <div id={id} className="sample-shelf" inert={!open} aria-hidden={!open}>
        <div className="min-h-0 overflow-hidden">
          <SampleChipRow samples={samples} onPick={onPick} className="mt-3 flex-wrap justify-center gap-1.5 [&>span]:hidden [&>button]:focus-visible:outline-offset-[-3px]" />
        </div>
      </div>
    </div>
  );
}
