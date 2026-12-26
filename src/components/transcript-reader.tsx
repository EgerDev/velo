import { useTextCopy } from "@/components/use-text-copy";
import { memo, useMemo, useState } from "react";
import {
  AlignLeft,
  BarChart3,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Download,
  FileArchive,
  Image as ImageIcon,
  Layers,
  List,
  Loader2,
  Pencil,
  Quote,
  Replace,
  RotateCcw,
  Search,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { renderQuoteCardPng } from "@/lib/quote-card";
import {
  analyzeTranscriptReadability,
  buildKeywordConcordance,
  cuesToParagraphs,
  detectTranscriptSilenceGaps,
  diffTranscriptCues,
  extractTranscriptEntities,
  splitHighlightSegments,
} from "@/lib/transcript-tools";
import { NLE_EXPORT_OPTIONS, type TranscriptViewProps } from "@/components/transcript-props";
import { VirtualRows } from "@/components/virtual-rows";

export function TranscriptReader(props: TranscriptViewProps) {
  const {
    searchQuery,
    setSearchQuery,
    searchRegex,
    setSearchRegex,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchError,
    searchMatchCount,
    readerMode,
    setReaderMode,
    copyFormattedTranscript,
    copiedFormat,
    downloadTranscriptFile,
    cues,
    deletedCueIds,
    toggleDeleteCue,
    excludeMatchingCues,
    keepOnlyMatchingCues,
    restoreAllCues,
    editCueText,
    cleanFillers,
    autoPunctuate,
    formatSpeakers,
    autoWrapLines,
    shiftTiming,
    lintReport,
    originalCues,
    baseCues,
    applyRedaction,
    applyFindReplace,
    canUndoEdits,
    undoEdits,
    seekTo,
    handleNleExport,
    loadingTranscript,
    filteredCues,
    activeCues,
    fps,
    setFps,
    showNleMenu,
    setShowNleMenu,
    translatedTo,
    stats,
    video,
  } = props;

  const { copy, fallback } = useTextCopy(activeCues);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [showSubtitlePro, setShowSubtitlePro] = useState(false);
  const [showInsights, setShowInsights] = useState(false);
  const [kwicTerm, setKwicTerm] = useState("");
  const [redactEmails, setRedactEmails] = useState(true);
  const [redactPhones, setRedactPhones] = useState(true);
  const [redactUrls, setRedactUrls] = useState(false);
  const [redactIps, setRedactIps] = useState(false);
  const [redactCustom, setRedactCustom] = useState("");
  const [showDiff, setShowDiff] = useState(false);
  const [shiftMsInput, setShiftMsInput] = useState("500");
  const [readerSize, setReaderSize] = useState<"sm" | "md" | "lg">("sm");
  const [replaceText, setReplaceText] = useState("");
  const paragraphs = useMemo(
    () => readerMode === "paragraphs" ? cuesToParagraphs(activeCues) : [],
    [readerMode, activeCues],
  );
  const diffSummary = useMemo(
    () => showSubtitlePro ? diffTranscriptCues(originalCues, baseCues, deletedCueIds) : null,
    [showSubtitlePro, originalCues, baseCues, deletedCueIds],
  );
  const readability = useMemo(() => showInsights ? analyzeTranscriptReadability(activeCues) : null, [showInsights, activeCues]);
  const silenceGaps = useMemo(() => showInsights ? detectTranscriptSilenceGaps(activeCues, 3) : [], [showInsights, activeCues]);
  const entities = useMemo(() => showInsights ? extractTranscriptEntities(activeCues) : null, [showInsights, activeCues]);
  const effectiveKwic = kwicTerm.trim() || (!searchRegex ? searchQuery.trim() : "");
  const kwicHits = useMemo(
    () => (showInsights && effectiveKwic ? buildKeywordConcordance(activeCues, effectiveKwic, 34, 40) : []),
    [showInsights, activeCues, effectiveKwic],
  );

  async function handleExportQuoteCard(quote: string, timestamp: string) {
    if (!video) return;
    try {
      const blob = await renderQuoteCardPng({
        quote,
        title: video.title,
        author: video.author,
        timestamp,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${video.id}-quote-${timestamp.replace(/:/g, "-")}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Downloaded 1200×630 Quote Card PNG.");
    } catch {
      toast.error("Could not render quote card PNG.");
    }
  }

  function handleCopyQuote(quote: string, startSec: number, startFormatted: string) {
    if (!video) return;
    const link = video.url ? `, https://youtu.be/${video.id}?t=${Math.floor(startSec)}` : "";
    const text = `"${quote}" — ${video.author} (${video.title} @ ${startFormatted}${link})`;
    void copy("quote", text, video.url ? "Copied attributed quote with timestamp link." : "Copied attributed quote.");
  }

  return (
    <div className="lg:col-span-7 space-y-4">
      {fallback}
      {/* Actions & Exporter Bar */}
      <div className="panel p-4 space-y-3">
        {/* Search Bar + Case/Regex toggles */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 size-3.5 text-subtle" />
              <input
                type="text"
                aria-label="Search transcript"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={searchRegex ? "Regex search (e.g. rust|borrow\\w+)..." : "Search words in transcript..."}
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-border bg-elevated text-xs text-fg placeholder:text-subtle focus:outline-none focus:ring-1 focus:ring-accent"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-subtle hover:text-fg cursor-pointer"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSearchCaseSensitive(!searchCaseSensitive)}
              aria-pressed={searchCaseSensitive}
              title="Match case"
              className={cn(
                "h-9 rounded-lg border px-2.5 font-mono text-xs transition-colors cursor-pointer",
                searchCaseSensitive
                  ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                  : "border-border bg-elevated text-muted hover:text-fg",
              )}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setSearchRegex(!searchRegex)}
              aria-pressed={searchRegex}
              title="Regular expression mode"
              className={cn(
                "h-9 rounded-lg border px-2.5 font-mono text-xs transition-colors cursor-pointer",
                searchRegex
                  ? "border-accent/50 bg-accent/15 text-accent font-semibold"
                  : "border-border bg-elevated text-muted hover:text-fg",
              )}
            >
              .*
            </button>
            <button
              type="button"
              onClick={() => setShowFindReplace((v) => !v)}
              aria-pressed={showFindReplace}
              title="Find & Replace across cues"
              className={cn(
                "h-9 rounded-lg border px-2.5 text-xs transition-colors cursor-pointer",
                showFindReplace
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : "border-border bg-elevated text-muted hover:text-fg",
              )}
            >
              <Replace className="size-3.5" />
            </button>
          </div>

          {searchError ? (
            <p className="text-[11px] text-danger">Regex error: {searchError}</p>
          ) : null}

          {showFindReplace ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-elevated/50 p-2">
              <input
                type="text"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder="Replace matches with…"
                aria-label="Replacement text"
                className="h-8 flex-1 min-w-36 rounded border border-border bg-surface px-2.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-accent"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 text-xs"
                disabled={!searchQuery.trim() || Boolean(searchError)}
                onClick={() => applyFindReplace(searchQuery, replaceText)}
              >
                Replace all
              </Button>
            </div>
          ) : null}

          {searchQuery.trim() && !searchError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
              <span className="font-mono">
                {searchMatchCount} match{searchMatchCount === 1 ? "" : "es"} in {filteredCues.length} cue
                {filteredCues.length === 1 ? "" : "s"}
              </span>
              {filteredCues.length > 0 ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={excludeMatchingCues}
                    className="rounded border border-border bg-elevated px-2 py-0.5 text-[11px] text-warn hover:border-warn/40 cursor-pointer"
                  >
                    Exclude matching
                  </button>
                  <button
                    type="button"
                    onClick={keepOnlyMatchingCues}
                    className="rounded border border-border bg-elevated px-2 py-0.5 text-[11px] text-accent hover:border-accent/40 cursor-pointer"
                  >
                    Keep only matching
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Cleanup + View mode toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border/60 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={cleanFillers}
            >
              <Sparkles className="size-3 text-accent" />
              Clean fillers & [tags]
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={autoPunctuate}
              title="Capitalize sentence starts & insert punctuation on ASR pauses"
            >
              Auto-punctuate
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={formatSpeakers}
              title="Label >> and - dialogue turns"
            >
              Speaker turns
            </Button>
            <Button
              type="button"
              variant={showSubtitlePro ? "secondary" : "outline"}
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={() => setShowSubtitlePro((v) => !v)}
              aria-expanded={showSubtitlePro}
            >
              <Sliders className="size-3" />
              Sync & QA
              {!lintReport.passed ? (
                <span className="rounded bg-warn/20 px-1 font-mono text-[9px] text-warn">
                  {lintReport.issueCount}
                </span>
              ) : null}
            </Button>
            <Button
              type="button"
              variant={showInsights ? "secondary" : "outline"}
              size="sm"
              className="h-7 gap-1 text-[11px]"
              onClick={() => setShowInsights((v) => !v)}
              aria-expanded={showInsights}
            >
              <BarChart3 className="size-3" />
              Insights & Redact
            </Button>
            {canUndoEdits ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-[11px] text-muted hover:text-fg"
                onClick={undoEdits}
              >
                <Undo2 className="size-3" />
                Undo edit
              </Button>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-border bg-elevated/60 p-0.5 font-mono text-[10px]">
              {(["sm", "md", "lg"] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setReaderSize(sz)}
                  className={cn(
                    "rounded px-1.5 py-0.5 uppercase cursor-pointer",
                    readerSize === sz ? "bg-surface text-fg font-semibold" : "text-muted hover:text-fg",
                  )}
                  title={`Reader text size: ${sz.toUpperCase()}`}
                >
                  {sz}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-border bg-elevated/60 p-0.5">
              <button
                type="button"
                onClick={() => setReaderMode("cues")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] cursor-pointer",
                  readerMode === "cues" ? "bg-accent text-accent-fg font-medium" : "text-muted hover:text-fg",
                )}
              >
                <List className="size-3" />
                Cues
              </button>
              <button
                type="button"
                onClick={() => setReaderMode("paragraphs")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] cursor-pointer",
                  readerMode === "paragraphs" ? "bg-accent text-accent-fg font-medium" : "text-muted hover:text-fg",
                )}
              >
                <AlignLeft className="size-3" />
                Paragraphs
              </button>
            </div>
          </div>
        </div>

        {/* Subtitle Mastering, Timing Shifter, Broadcast CPS/42-Char Linter & Diff Inspector */}
        {diffSummary ? (
          <div className="rounded-lg border border-border bg-elevated/40 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                Timing Shifter (±ms & FPS Pullup)
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <input
                  type="number"
                  value={shiftMsInput}
                  onChange={(e) => setShiftMsInput(e.target.value)}
                  aria-label="Shift milliseconds"
                  className="h-7 w-20 rounded border border-border bg-surface px-2 font-mono text-[11px] text-fg"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => shiftTiming(-(Math.abs(Number(shiftMsInput)) || 0))}
                >
                  -ms
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => shiftTiming(Math.abs(Number(shiftMsInput)) || 0)}
                >
                  +ms
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => shiftTiming(0, 23.976 / 25)}
                >
                  25→23.976
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 font-mono text-[10px]"
                  onClick={() => shiftTiming(0, 25 / 23.976)}
                >
                  23.976→25
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div className="text-[11px]">
                <span className="font-mono uppercase text-[10px] text-subtle mr-2">Broadcast QA:</span>
                {lintReport.passed ? (
                  <span className="text-ok font-medium">Passed (≤20 CPS, ≤42 chars/line, no overlaps)</span>
                ) : (
                  <span className="text-warn">
                    {lintReport.highCpsCount} fast CPS · {lintReport.longLineCount} long line(s) · {lintReport.overlapCount} overlap(s)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 text-[11px]"
                  onClick={autoWrapLines}
                >
                  Auto-wrap 42 chars & fix overlaps
                </Button>
                {diffSummary.modifiedCount > 0 || diffSummary.removedCount > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => setShowDiff((d) => !d)}
                  >
                    Diff ({diffSummary.modifiedCount} edited, {diffSummary.removedCount} removed)
                  </Button>
                ) : null}
              </div>
            </div>

            {showDiff && diffSummary.samples.length > 0 ? (
              <div className="max-h-40 overflow-y-auto rounded border border-border/60 bg-bg/70 p-2 space-y-1.5 font-mono text-[10px]">
                {diffSummary.samples.map((s) => (
                  <div key={s.cueId} className="space-y-0.5">
                    <div className="text-subtle">{s.startFormatted}</div>
                    <div className="text-danger line-through">- {s.before}</div>
                    <div className="text-ok">+ {s.after}</div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Insights & Privacy Lab: Readability, KWIC Concordance, Silence Gaps, Entities & PII Redactor */}
        {readability && entities ? (
          <div className="rounded-lg border border-border bg-elevated/40 p-3 space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-md border border-border/60 bg-surface/60 p-2">
                <div className="font-mono text-[10px] uppercase text-subtle">Flesch Ease</div>
                <div className="font-mono text-sm font-semibold text-fg">{readability.fleschEase} / 100</div>
                <div className="text-[10px] text-muted truncate">{readability.label}</div>
              </div>
              <div className="rounded-md border border-border/60 bg-surface/60 p-2">
                <div className="font-mono text-[10px] uppercase text-subtle">Grade Level</div>
                <div className="font-mono text-sm font-semibold text-fg">Grade {readability.gradeLevel}</div>
                <div className="text-[10px] text-muted">{readability.avgWordsPerSentence} words/sent</div>
              </div>
              <div className="rounded-md border border-border/60 bg-surface/60 p-2">
                <div className="font-mono text-[10px] uppercase text-subtle">Lexical Diversity</div>
                <div className="font-mono text-sm font-semibold text-fg">{readability.lexicalDiversityPct}%</div>
                <div className="text-[10px] text-muted">unique vocabulary</div>
              </div>
              <div className="rounded-md border border-border/60 bg-surface/60 p-2">
                <div className="font-mono text-[10px] uppercase text-subtle">Silence Gaps (≥3s)</div>
                <div className="font-mono text-sm font-semibold text-fg">{silenceGaps.length}</div>
                <div className="text-[10px] text-muted">
                  {Math.round(silenceGaps.reduce((s, g) => s + g.gapSec, 0))}s total pause
                </div>
              </div>
            </div>

            {/* Keyword Concordance (KWIC) */}
            <div className="space-y-1.5 border-t border-border/60 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                  Keyword Concordance (KWIC)
                </span>
                <input
                  type="text"
                  value={kwicTerm}
                  onChange={(e) => setKwicTerm(e.target.value)}
                  placeholder="Word or phrase for concordance…"
                  aria-label="Concordance keyword"
                  className="h-7 w-52 rounded border border-border bg-surface px-2 text-[11px] text-fg"
                />
              </div>
              {effectiveKwic ? (
                kwicHits.length > 0 ? (
                  <div className="max-h-36 overflow-y-auto rounded border border-border/60 bg-bg/70 p-2 space-y-1 font-mono text-[10px]">
                    {kwicHits.map((hit, i) => (
                      <button
                        key={`${hit.cueId}-${i}`}
                        type="button"
                        disabled={!video?.url}
                        onClick={() => seekTo(hit.start)}
                        className="flex w-full items-baseline gap-2 text-left hover:bg-elevated/60 rounded px-1 py-0.5 cursor-pointer"
                      >
                        <span className="shrink-0 text-accent">{hit.startFormatted}</span>
                        <span className="truncate text-muted text-right flex-1">{hit.left}</span>
                        <mark className="shrink-0 rounded bg-accent/25 px-1 text-fg font-semibold">{hit.match}</mark>
                        <span className="truncate text-muted flex-1">{hit.right}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-subtle">No concordance hits for “{effectiveKwic}”.</p>
                )
              ) : (
                <p className="text-[11px] text-subtle">Type a keyword above (or use the search bar) to view aligned context lines.</p>
              )}
            </div>

            {/* Pacing / Silence Gaps */}
            {silenceGaps.length > 0 ? (
              <div className="space-y-1 border-t border-border/60 pt-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                  Pacing & Dead-Air Gaps (click to jump)
                </span>
                <div className="flex flex-wrap gap-1">
                  {silenceGaps.slice(0, 16).map((g) => (
                    <button
                      key={`${g.afterCueId}-${g.startSec}`}
                      type="button"
                      disabled={!video?.url}
                      onClick={() => seekTo(g.startSec)}
                      className="rounded border border-border bg-surface/70 px-1.5 py-0.5 font-mono text-[10px] text-muted hover:text-fg hover:border-accent/40 cursor-pointer"
                    >
                      {g.startFormatted} ({g.gapSec}s)
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Named Entities, Acronyms, Stats & Questions */}
            {(entities.acronyms.length > 0 || entities.properNouns.length > 0 || entities.stats.length > 0 || entities.questions.length > 0) ? (
              <div className="space-y-1.5 border-t border-border/60 pt-2">
                <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
                  Extracted Entities, Acronyms, Stats & Questions
                </span>
                {entities.acronyms.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-subtle">Acronyms:</span>
                    {entities.acronyms.slice(0, 10).map((a) => (
                      <button
                        key={a.term}
                        type="button"
                        onClick={() => setKwicTerm(a.term)}
                        className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-fg hover:border-accent/50 cursor-pointer"
                      >
                        {a.term} ({a.count})
                      </button>
                    ))}
                  </div>
                ) : null}
                {entities.properNouns.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-subtle">Topics/Entities:</span>
                    {entities.properNouns.slice(0, 10).map((p) => (
                      <button
                        key={p.term}
                        type="button"
                        onClick={() => setKwicTerm(p.term)}
                        className="rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:text-fg cursor-pointer"
                      >
                        {p.term} <span className="opacity-60">{p.count}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {entities.stats.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] text-subtle">Numbers/Stats:</span>
                    {entities.stats.slice(0, 10).map((s, idx) => (
                      <button
                        key={`${s.cueId}-${idx}`}
                        type="button"
                        disabled={!video?.url}
                        onClick={() => seekTo(s.start)}
                        className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-accent cursor-pointer"
                      >
                        {s.value} @ {s.startFormatted}
                      </button>
                    ))}
                  </div>
                ) : null}
                {entities.questions.length > 0 ? (
                  <div className="max-h-24 overflow-y-auto space-y-0.5 text-[11px]">
                    <span className="text-[10px] text-subtle">Questions ({entities.questions.length}):</span>
                    {entities.questions.slice(0, 6).map((q) => (
                      <button
                        key={q.cueId}
                        type="button"
                        disabled={!video?.url}
                        onClick={() => seekTo(q.start)}
                        className="block w-full truncate text-left text-muted hover:text-fg cursor-pointer"
                      >
                        <span className="font-mono text-[10px] text-accent mr-1.5">{q.startFormatted}</span>
                        {q.text}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Regex PII / Word Redactor */}
            <div className="space-y-2 border-t border-border/60 pt-2">
              <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-subtle">
                <ShieldAlert className="size-3 text-warn" />
                PII & Custom Word Redactor
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={redactEmails} onChange={(e) => setRedactEmails(e.target.checked)} className="accent-[var(--accent)]" />
                  Emails
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={redactPhones} onChange={(e) => setRedactPhones(e.target.checked)} className="accent-[var(--accent)]" />
                  Phones
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={redactUrls} onChange={(e) => setRedactUrls(e.target.checked)} className="accent-[var(--accent)]" />
                  URLs
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={redactIps} onChange={(e) => setRedactIps(e.target.checked)} className="accent-[var(--accent)]" />
                  IPs
                </label>
                <input
                  type="text"
                  value={redactCustom}
                  onChange={(e) => setRedactCustom(e.target.value)}
                  placeholder="Custom words (comma-separated)…"
                  aria-label="Custom words to redact"
                  className="h-7 flex-1 min-w-36 rounded border border-border bg-surface px-2 text-[11px] text-fg"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 text-[11px]"
                  onClick={() =>
                    applyRedaction({
                      emails: redactEmails,
                      phones: redactPhones,
                      urls: redactUrls,
                      ips: redactIps,
                      customWords: redactCustom.split(",").map((w) => w.trim()).filter(Boolean),
                    })
                  }
                >
                  Redact cues
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Copy / download actions */}
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            className="h-8 text-xs font-medium border border-border"
            onClick={() => void copyFormattedTranscript("plain")}
          >
            {copiedFormat === "plain" ? <Check className="text-success" /> : <Copy />}
            Copy text
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="h-8 text-xs font-medium border border-border"
            onClick={() => void copyFormattedTranscript("timestamped")}
          >
            {copiedFormat === "timestamped" ? <Check className="text-success" /> : <Clock />}
            Copy with times
          </Button>
          {(["srt", "vtt", "txt", "json", "md", "csv", "ass", "lrc", "anki", "html", "labels"] as const).map((format) => (
            <Button
              key={format}
              variant="outline"
              size="sm"
              className="h-8 px-2.5 font-mono text-[11px] font-medium border border-border"
              onClick={() => downloadTranscriptFile(format)}
            >
              <Download className="size-3 mr-1" />.{format.toUpperCase()}
            </Button>
          ))}
          <Button
            variant="secondary"
            size="sm"
            className="h-8 px-2.5 font-mono text-[11px] font-medium border border-accent/30 text-accent"
            onClick={() => downloadTranscriptFile("zip")}
            title="Download all 11 subtitle & transcript formats in one ZIP bundle"
          >
            <FileArchive className="size-3 mr-1" />
            All .ZIP
          </Button>
        </div>

        {/* Analytics bar: words, WPM, reading time, unique vocabulary */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-subtle">
          <span>{stats.words.toLocaleString()} words</span>
          <span>{stats.uniqueWords.toLocaleString()} unique</span>
          {stats.speakingRateWpm ? <span>{stats.speakingRateWpm} WPM</span> : null}
          <span>~{stats.readingMinutes} min read</span>
          <span>{stats.cuesCount} cues</span>
          {stats.excludedCount > 0 ? <span className="text-warn">{stats.excludedCount} removed</span> : null}
          {translatedTo ? (
            <span className="ml-auto rounded-full bg-accent/15 px-2 py-0.5 text-accent">
              translated → {translatedTo.name}
            </span>
          ) : null}
        </div>

        {/* Top Keywords Chips */}
        {stats.topKeywords.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 pt-1">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle mr-1">Keywords:</span>
            {stats.topKeywords.slice(0, 10).map((kw) => (
              <button
                key={kw.word}
                type="button"
                onClick={() => setSearchQuery(kw.word)}
                className="rounded-full border border-border bg-elevated/60 px-2 py-0.5 font-mono text-[10px] text-muted hover:text-fg hover:border-accent/40 cursor-pointer"
                title={`Filter transcript by "${kw.word}"`}
              >
                {kw.word} <span className="opacity-60">{kw.count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* NLE Marker Export Accordion */}
      <div className="panel p-4 space-y-3">
        <button
          type="button"
          onClick={() => setShowNleMenu(!showNleMenu)}
          aria-expanded={showNleMenu}
          className="flex items-center justify-between w-full text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-accent" />
            <span className="text-xs font-semibold text-fg">
              NLE Timeline Marker Exporters (DaVinci, Final Cut, Premiere, Audacity)
            </span>
          </div>
          <ChevronDown className={cn("size-4 text-subtle transition-transform", showNleMenu && "rotate-180")} />
        </button>

        {showNleMenu && (
          <div className="pt-2 border-t border-border space-y-3">
            <div className="flex items-center justify-between text-xs text-muted">
              <span>Framerate (FPS):</span>
              <div className="flex items-center gap-1 font-mono">
                {[24, 25, 29.97, 30, 59.94, 60].map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFps(f)}
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                      fps === f ? "bg-accent text-accent-fg" : "bg-elevated text-muted hover:text-fg",
                    )}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {NLE_EXPORT_OPTIONS.map((nle) => (
                <button
                  key={nle.id}
                  type="button"
                  onClick={() => handleNleExport(nle.id)}
                  className="flex flex-col items-start p-3 rounded-xl border border-border/80 bg-elevated/40 hover:bg-elevated hover:border-accent/40 transition-interactive text-left group cursor-pointer"
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="text-xs font-semibold text-fg">{nle.name}</span>
                    <span className={cn("text-[10px] font-mono font-medium px-1.5 py-0.2 rounded border", nle.color)}>
                      {nle.badge}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted line-clamp-1">{nle.desc}</p>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Exclusion Summary if any deleted */}
      {deletedCueIds.size > 0 && (
        <div className="flex items-center justify-between p-2.5 rounded-lg bg-warn/10 border border-warn/30 text-xs text-warn">
          <span>{deletedCueIds.size} unwanted segment(s) excluded from export</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 text-xs text-warn hover:text-fg"
            onClick={restoreAllCues}
          >
            <RotateCcw className="size-3 mr-1" />
            Restore All
          </Button>
        </div>
      )}

      {/* Interactive Cue / Paragraph Reader Container */}
      <div className="panel overflow-hidden">
        <div className="p-3 bg-surface border-b border-border flex items-center justify-between text-xs text-muted">
          <span>
            {readerMode === "paragraphs"
              ? `${paragraphs.length} paragraphs`
              : `Showing ${filteredCues.length} of ${cues.length} cues${searchQuery ? ` matching "${searchQuery}"` : ""}`}
          </span>
          <span>{readerMode === "paragraphs" ? (video?.url ? "Click timestamps to seek" : "") : "Edit or exclude cues"}</span>
        </div>

        <div className="min-h-[320px]">
          {loadingTranscript ? (
            <div className="p-4 py-12 flex flex-col items-center justify-center text-muted gap-2 text-xs">
              <Loader2 className="size-6 animate-spin text-accent" />
              Loading and parsing subtitles…
            </div>
          ) : readerMode === "paragraphs" ? (
            <VirtualRows
              className="max-h-[72dvh] overflow-y-auto p-4"
              items={paragraphs}
              getKey={(_, index) => index}
              estimateSize={96}
              gap={16}
              renderRow={(p) => (
                <p
                  className={cn(
                    "leading-relaxed text-fg",
                    readerSize === "lg" ? "text-base" : readerSize === "md" ? "text-sm" : "text-xs",
                  )}
                >
                  <button
                    type="button"
                    disabled={!video?.url}
                    onClick={() => seekTo(p.start)}
                    className="mr-2 inline rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent hover:bg-accent/25 cursor-pointer"
                  >
                    {p.startFormatted}
                  </button>
                  <HighlightedText text={p.text} query={searchQuery} regex={searchRegex} caseSensitive={searchCaseSensitive} />
                </p>
              )}
            />
          ) : filteredCues.length === 0 ? (
            <div className="p-4 py-12 text-center text-muted text-xs">No matching cues found.</div>
          ) : (
            <CueRows
              cues={filteredCues}
              deletedCueIds={deletedCueIds}
              searchQuery={searchQuery}
              searchRegex={searchRegex}
              searchCaseSensitive={searchCaseSensitive}
              readerSize={readerSize}
              canSeek={Boolean(video?.url)}
              seekTo={seekTo}
              toggleDeleteCue={toggleDeleteCue}
              editCueText={editCueText}
              onCopyQuote={handleCopyQuote}
              onQuoteCard={(text, ts) => void handleExportQuoteCard(text, ts)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function HighlightedText(props: { text: string; query: string; regex: boolean; caseSensitive: boolean }) {
  if (!props.query.trim()) return <>{props.text}</>;
  const segments = splitHighlightSegments(props.text, props.query, {
    regex: props.regex,
    caseSensitive: props.caseSensitive,
  });
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark key={i} className="rounded bg-accent/25 px-0.5 text-fg">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

const CueRows = memo(function CueRows({
  cues,
  deletedCueIds,
  searchQuery,
  searchRegex,
  searchCaseSensitive,
  readerSize,
  canSeek,
  seekTo,
  toggleDeleteCue,
  editCueText,
  onCopyQuote,
  onQuoteCard,
}: {
  cues: TranscriptViewProps["filteredCues"];
  deletedCueIds: TranscriptViewProps["deletedCueIds"];
  searchQuery: string;
  searchRegex: boolean;
  searchCaseSensitive: boolean;
  readerSize: "sm" | "md" | "lg";
  canSeek: boolean;
  seekTo: TranscriptViewProps["seekTo"];
  toggleDeleteCue: TranscriptViewProps["toggleDeleteCue"];
  editCueText: TranscriptViewProps["editCueText"];
  onCopyQuote: (text: string, startSec: number, startFormatted: string) => void;
  onQuoteCard: (text: string, startFormatted: string) => void;
}) {
  // Bind the draft to this immutable cue. A redaction or track change
  // replaces its object even if the numeric cue ID stays the same.
  const [editingCue, setEditingCue] = useState<TranscriptViewProps["filteredCues"][number] | null>(null);
  const [draft, setDraft] = useState("");

  return (
    <VirtualRows
      items={cues}
      className="max-h-[72dvh] overflow-y-auto p-4"
      getKey={(cue) => cue.id}
      estimateSize={48}
      gap={10}
      renderRow={(cue, index) => {
        const isDeleted = deletedCueIds.has(cue.id);
        const isEditing = editingCue === cue;
        return (
          <div
            className={cn(
              "flex items-start justify-between gap-3 group rounded-lg p-2 transition-colors",
              index > 0 && "border-t border-border/40 rounded-t-none",
              isDeleted ? "opacity-35 line-through bg-danger/5" : "hover:bg-elevated/60",
            )}
          >
            <button
              type="button"
              disabled={!canSeek}
              onClick={() => seekTo(cue.start)}
              className="font-mono text-xs text-accent font-semibold hover:underline shrink-0 pt-0.5 cursor-pointer focus:outline-hidden focus:ring-1 focus:ring-accent rounded-sm"
              title={canSeek ? `Jump video to ${cue.startFormatted}` : undefined}
            >
              {cue.startFormatted}
            </button>
            {isEditing ? (
              <div className="flex flex-1 items-center gap-1.5">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      editCueText(cue.id, draft);
                      setEditingCue(null);
                    } else if (e.key === "Escape") {
                      setEditingCue(null);
                    }
                  }}
                  aria-label="Edit cue text"
                  autoFocus
                  className="h-7 min-w-0 flex-1 rounded border border-accent/50 bg-surface px-2 text-xs text-fg focus:outline-none"
                />
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={() => {
                    editCueText(cue.id, draft);
                    setEditingCue(null);
                  }}
                >
                  Save
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[11px]"
                  aria-label="Cancel cue edit"
                  onClick={() => setEditingCue(null)}
                >
                  <X className="size-3" />
                </Button>
              </div>
            ) : (
              <button
                type="button"
                dir="auto"
                className={cn(
                  "text-fg text-start leading-relaxed flex-1 whitespace-pre-line cursor-pointer hover:text-fg transition-colors bg-transparent border-0 p-0 focus:outline-hidden focus:ring-1 focus:ring-accent/40 rounded-sm",
                  readerSize === "lg" ? "text-base" : readerSize === "md" ? "text-sm" : "text-xs",
                )}
                disabled={!canSeek}
                onClick={() => seekTo(cue.start)}
              >
                <HighlightedText
                  text={cue.text}
                  query={searchQuery}
                  regex={searchRegex}
                  caseSensitive={searchCaseSensitive}
                />
              </button>
            )}
            <div className="flex items-center gap-0.5 shrink-0 pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity">
              {!isEditing ? (
                <>
                  <button
                    type="button"
                    onClick={() => onCopyQuote(cue.text, cue.start, cue.startFormatted)}
                    className="text-subtle hover:text-fg p-1 cursor-pointer rounded-sm"
                    title="Copy timestamped quote"
                  >
                    <Quote className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onQuoteCard(cue.text, cue.startFormatted)}
                    className="text-subtle hover:text-fg p-1 cursor-pointer rounded-sm"
                    title="Export 1200×630 Quote Card PNG"
                  >
                    <ImageIcon className="size-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCue(cue);
                      setDraft(cue.text);
                    }}
                    className="text-subtle hover:text-fg p-1 cursor-pointer rounded-sm"
                    title="Edit cue text"
                  >
                    <Pencil className="size-3" />
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => toggleDeleteCue(cue.id)}
                className="text-subtle hover:text-danger p-1 cursor-pointer rounded-sm"
                title={isDeleted ? "Restore cue" : "Remove unwanted section"}
              >
                {isDeleted ? <RotateCcw className="size-3.5" /> : <Trash2 className="size-3.5" />}
              </button>
            </div>
          </div>
        );
      }}
    />
  );
});
