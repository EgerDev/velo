import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { strToU8, zipSync } from "fflate";
import { toast } from "@/lib/lazy-toast";
import { type ResolvedVideo } from "@/lib/youtube";
import {
  AI_PROMPT_TEMPLATES,
  cuesToJson,
  cuesToPlainText,
  cuesToSrt,
  cuesToVtt,
  type TranscriptCue,
} from "@/lib/transcript";
import { parseChapters } from "@/lib/chapters";
import { downloadTextFile } from "@/lib/download-file";
import {
  analyzeTranscriptAnalytics,
  analyzeTranscriptReadability,
  autoPunctuateCues,
  autoWrapSubtitleCues,
  cleanTranscriptCues,
  cuesToAnkiTsv,
  cuesToAss,
  cuesToAudacityLabels,
  cuesToCsv,
  cuesToLrc,
  cuesToMarkdown,
  cuesToStandaloneHtml,
  detectTranscriptSilenceGaps,
  diffTranscriptCues,
  extractTranscriptEntities,
  filterCuesAdvanced,
  findAndReplaceCues,
  formatSpeakerTurns,
  lintSubtitles,
  mergeBilingualCues,
  parseLocalSubtitleFile,
  redactTranscriptCues,
  shiftCueTimings,
  type RedactOptions,
} from "@/lib/transcript-tools";
import type { TranscriptDownloadFormat } from "@/components/transcript-props";
import { type NLEExportFormat } from "@/lib/nle-export";
import { fetchTranscript, resolveVideo } from "@/lib/resolve-video";
import { withMetadataCookies } from "@/lib/metadata-payload";
import { TranscriptView } from "@/components/transcript-view";
import {
  copyAiPrompt as copyAiPromptExport,
  copyTranscript,
  downloadTranscriptFile as downloadTranscriptExport,
  exportNleFile,
} from "@/lib/transcript-export";

type TranscriptStudioProps = {
  initialUrl?: string;
  signedIn?: boolean;
  preferredLang?: string | null;
  onOpenInDownloader?: (url: string) => void;
};

const SAMPLE_PODCASTS = [
  { label: "Lex Fridman", tag: "podcast · 2h+", query: "https://www.youtube.com/watch?v=L_Guz73e6fw" },
  { label: "Huberman Lab", tag: "podcast · chapters", query: "https://www.youtube.com/watch?v=gXDMoiEkyuQ" },
  { label: "Veritasium", tag: "math · captions", query: "https://www.youtube.com/watch?v=HeQX2HjkcNo" },
  { label: "3Blue1Brown", tag: "lecture · math", query: "https://www.youtube.com/watch?v=aircAruvnKk" },
];

function safeFilenameStem(title: string): string {
  return title.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 60) || "transcript";
}

export function TranscriptStudio({ initialUrl = "", signedIn = false, preferredLang = null, onOpenInDownloader }: TranscriptStudioProps) {
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [video, setVideo] = useState<ResolvedVideo | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState<string>("");
  const [secondaryLanguage, setSecondaryLanguage] = useState<string>("");
  const [secondaryCues, setSecondaryCues] = useState<TranscriptCue[]>([]);
  const [loadingSecondary, setLoadingSecondary] = useState(false);
  // YouTube auto-translate target ("" = original). Kept across track changes;
  // a track that can't be translated just shows its original text.
  const [translateTo, setTranslateTo] = useState<string>("");
  const [translatedTo, setTranslatedTo] = useState<{ code: string; name: string } | null>(null);
  const [originalCues, setOriginalCues] = useState<TranscriptCue[]>([]);
  const [baseCues, setBaseCues] = useState<TranscriptCue[]>([]);
  const [undoStack, setUndoStack] = useState<TranscriptCue[][]>([]);
  const [deletedCueIds, setDeletedCueIds] = useState<Set<number>>(new Set());
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [readerMode, setReaderMode] = useState<"cues" | "paragraphs">("cues");
  const [playingTime, setPlayingTime] = useState<number | null>(null);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);
  const [copiedFormat, setCopiedFormat] = useState<string | null>(null);
  const [showNleMenu, setShowNleMenu] = useState(false);
  const [fps, setFps] = useState<number>(30);
  const [error, setError] = useState<string | null>(null);

  const cues = useMemo(
    () => (secondaryCues.length ? mergeBilingualCues(baseCues, secondaryCues) : baseCues),
    [baseCues, secondaryCues],
  );

  // Active cues excluding deleted/removed sections
  const activeCues = useMemo(() => {
    return cues.filter((cue) => !deletedCueIds.has(cue.id));
  }, [cues, deletedCueIds]);

  const deferredQuery = useDeferredValue(searchQuery);
  const searchResult = useMemo(
    () =>
      filterCuesAdvanced(cues, deferredQuery, {
        regex: searchRegex,
        caseSensitive: searchCaseSensitive,
      }),
    [cues, deferredQuery, searchRegex, searchCaseSensitive],
  );
  const filteredCues = searchResult.cues;

  const lintReport = useMemo(() => lintSubtitles(activeCues), [activeCues]);
  const diffSummary = useMemo(
    () => diffTranscriptCues(originalCues, baseCues, deletedCueIds),
    [originalCues, baseCues, deletedCueIds],
  );
  const readability = useMemo(() => analyzeTranscriptReadability(activeCues), [activeCues]);
  const silenceGaps = useMemo(() => detectTranscriptSilenceGaps(activeCues, 3), [activeCues]);
  const entities = useMemo(() => extractTranscriptEntities(activeCues), [activeCues]);

  // Word statistics, WPM speaking pace & top keywords
  const stats = useMemo(() => {
    const analytics = analyzeTranscriptAnalytics(activeCues);
    const readingMinutes = Math.max(1, Math.round(analytics.words / 200));
    return {
      words: analytics.words,
      uniqueWords: analytics.uniqueWords,
      speakingRateWpm: analytics.speakingRateWpm,
      readingMinutes,
      cuesCount: activeCues.length,
      excludedCount: deletedCueIds.size,
      topKeywords: analytics.topKeywords,
    };
  }, [activeCues, deletedCueIds]);

  const videoReqRef = useRef(0);
  const reqIdRef = useRef(0);
  const secondaryReqRef = useRef(0);

  function resetPendingTracks() {
    ++reqIdRef.current;
    ++secondaryReqRef.current;
    setLoadingSecondary(false);
    setLoadingTranscript(false);
    setSecondaryLanguage("");
    setSecondaryCues([]);
    setTranslatedTo(null);
  }

  async function loadVideoTranscript(targetUrl: string) {
    const cleanUrl = targetUrl.trim();
    if (!cleanUrl) return;

    const currentReq = ++videoReqRef.current;
    setError(null);
    setLoading(true);
    resetPendingTracks();
    try {
      const resolved = await resolveVideo({ data: withMetadataCookies(signedIn, { url: cleanUrl }) });
      if (currentReq !== videoReqRef.current) return;
      resetPendingTracks();
      setVideo(resolved);
      setOriginalCues([]);
      setUndoStack([]);

      if (!resolved.captions || resolved.captions.length === 0) {
        setError("No subtitle or transcript tracks found for this video.");
        setBaseCues([]);
        setUndoStack([]);
        return;
      }

      const wantedLang =
        preferredLang ||
        (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("lang") : null);
      const defaultTrack =
        (wantedLang ? resolved.captions.find((c) => c.languageCode === wantedLang) : undefined) ??
        resolved.captions.find((c) => c.languageCode === "en") ??
        resolved.captions[0];
      setSelectedLanguage(defaultTrack.vssId);
      await loadCaptionContent(resolved, defaultTrack.vssId, translateTo);
    } catch (err) {
      if (currentReq !== videoReqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load video transcripts.");
      setVideo(null);
      setBaseCues([]);
      setUndoStack([]);
    } finally {
      if (currentReq === videoReqRef.current) setLoading(false);
    }
  }

  const bootedRef = useRef(false);
  useEffect(() => {
    if (bootedRef.current || !initialUrl.trim()) return;
    bootedRef.current = true;
    void loadVideoTranscript(initialUrl);
  }, [initialUrl]);


  const seekTo = useCallback((time: number) => {
    setPlayingTime(time);
    const iframe = document.getElementById("transcript-studio-iframe") as HTMLIFrameElement | null;
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage(
        JSON.stringify({
          event: "command",
          func: "seekTo",
          args: [time, true],
        }),
        "*",
      );
    }
  }, []);

  async function loadCaptionContent(target: ResolvedVideo, vssId: string, tlang: string) {
    const currentReq = ++reqIdRef.current;
    setError(null);
    setLoadingTranscript(true);
    setDeletedCueIds(new Set());
    try {
      const track = target.captions.find((c) => c.vssId === vssId);
      const wantTlang = tlang && track?.translatable ? tlang : undefined;
      const fetchCues = (translate: string | undefined) =>
        fetchTranscript({
          data: withMetadataCookies(signedIn, { id: target.id, vssId, languageCode: track?.languageCode, tlang: translate }),
        });
      let res: Awaited<ReturnType<typeof fetchTranscript>>;
      try {
        res = await fetchCues(wantTlang);
      } catch (err) {
        if (!wantTlang) throw err;
        res = await fetchCues(undefined);
        if (currentReq === reqIdRef.current) {
          toast.warning("YouTube refused the translation right now — showing the original text.");
        }
      }
      if (currentReq !== reqIdRef.current) return;
      setOriginalCues(res.cues);
      setBaseCues(res.cues);
      setUndoStack([]);
      setTranslatedTo(res.translatedTo);
    } catch (err) {
      if (currentReq !== reqIdRef.current) return;
      setError(err instanceof Error ? err.message : "Could not fetch transcript text.");
      setTranslatedTo(null);
      setBaseCues([]);
    } finally {
      if (currentReq === reqIdRef.current) {
        setLoadingTranscript(false);
      }
    }
  }

  async function handleSecondaryLanguageChange(vssId: string) {
    const request = ++secondaryReqRef.current;
    setLoadingSecondary(false);
    setSecondaryLanguage(vssId);
    if (!vssId || !video) {
      setSecondaryCues([]);
      return;
    }
    const track = video.captions.find((c) => c.vssId === vssId);
    if (!track) return;
    setLoadingSecondary(true);
    try {
      const res = await fetchTranscript({
        data: withMetadataCookies(signedIn, { id: video.id, vssId, languageCode: track.languageCode }),
      });
      if (request !== secondaryReqRef.current) return;
      setSecondaryCues(res.cues);
      toast.success(`Merged bilingual track: ${track.languageName}`);
    } catch {
      if (request !== secondaryReqRef.current) return;
      toast.error("Couldn’t load the secondary caption track.");
      setSecondaryLanguage("");
      setSecondaryCues([]);
    } finally {
      if (request === secondaryReqRef.current) setLoadingSecondary(false);
    }
  }

  function handleLanguageChange(vssId: string) {
    if (!video || (vssId === selectedLanguage && baseCues.length > 0)) return;
    setSelectedLanguage(vssId);
    void loadCaptionContent(video, vssId, translateTo);
  }

  function handleTranslateChange(code: string) {
    if (!video || code === translateTo) return;
    setTranslateTo(code);
    void loadCaptionContent(video, selectedLanguage, code);
  }

  const selectedTrack = video?.captions.find((c) => c.vssId === selectedLanguage) ?? null;
  const translationLanguages = video?.translationLanguages ?? [];
  const canTranslate = Boolean(selectedTrack?.translatable) && translationLanguages.length > 0;

  const toggleDeleteCue = useCallback((id: number) => {
    setDeletedCueIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  function excludeMatchingCues() {
    if (!searchQuery.trim() || !filteredCues.length) return;
    setDeletedCueIds((prev) => {
      const next = new Set(prev);
      for (const cue of filteredCues) next.add(cue.id);
      return next;
    });
    toast.success(`Excluded ${filteredCues.length} matching cues.`);
  }

  function keepOnlyMatchingCues() {
    if (!searchQuery.trim() || !filteredCues.length) return;
    const matchIds = new Set(filteredCues.map((c) => c.id));
    setDeletedCueIds(new Set(cues.filter((c) => !matchIds.has(c.id)).map((c) => c.id)));
    toast.success(`Kept ${filteredCues.length} matching cues.`);
  }

  function restoreAllCues() {
    setDeletedCueIds(new Set());
    toast.success("Restored all deleted segments.");
  }

  function pushEdit(nextCues: TranscriptCue[]) {
    setUndoStack((prev) => [...prev.slice(-19), baseCues]);
    setBaseCues(nextCues);
  }

  const editCueText = useCallback(
    (id: number, nextText: string) => {
      const clean = nextText.trim();
      if (!clean) return;
      setUndoStack((prev) => [...prev.slice(-19), baseCues]);
      setBaseCues((prev) => prev.map((c) => (c.id === id ? { ...c, text: clean } : c)));
    },
    [baseCues],
  );

  function cleanFillers() {
    const result = cleanTranscriptCues(baseCues);
    if (result.changedCount === 0) {
      toast.info("No filler words or [bracket] tags found.");
      return;
    }
    pushEdit(result.cues);
    toast.success(`Cleaned ${result.changedCount} cue${result.changedCount === 1 ? "" : "s"}.`);
  }

  function autoPunctuate() {
    const result = autoPunctuateCues(baseCues);
    if (result.changedCount === 0) {
      toast.info("Transcript already looks punctuated.");
      return;
    }
    pushEdit(result.cues);
    toast.success(`Auto-punctuated ${result.changedCount} cue${result.changedCount === 1 ? "" : "s"}.`);
  }

  function formatSpeakers() {
    const result = formatSpeakerTurns(baseCues);
    if (result.speakerChanges === 0) {
      toast.info("No speaker-change markers (>> or -) detected.");
      return;
    }
    pushEdit(result.cues);
    toast.success(`Labeled ${result.speakerChanges} speaker turns.`);
  }

  function autoWrapLines() {
    const result = autoWrapSubtitleCues(baseCues, 42);
    if (result.changedCount === 0) {
      toast.info("All cues already satisfy 42-char broadcast wrapping.");
      return;
    }
    pushEdit(result.cues);
    toast.success(`Wrapped & normalized ${result.changedCount} subtitle cue${result.changedCount === 1 ? "" : "s"}.`);
  }

  function shiftTiming(offsetMs: number, rateScale = 1) {
    if (offsetMs === 0 && rateScale === 1) return;
    pushEdit(shiftCueTimings(baseCues, offsetMs, rateScale));
    const parts: string[] = [];
    if (offsetMs !== 0) parts.push(`${offsetMs > 0 ? "+" : ""}${offsetMs}ms`);
    if (rateScale !== 1) parts.push(`×${rateScale.toFixed(4)}`);
    toast.success(`Shifted subtitle timing (${parts.join(", ")}).`);
  }

  function applyRedaction(opts: RedactOptions): number {
    const res = redactTranscriptCues(baseCues, opts);
    if (res.redactionCount === 0) {
      toast.info("No matching PII or terms found to redact.");
      return 0;
    }
    pushEdit(res.cues);
    toast.success(`Redacted ${res.redactionCount} match${res.redactionCount === 1 ? "" : "es"}.`);
    return res.redactionCount;
  }

  function importLocalSubtitle(raw: string, filename: string) {
    const parsed = parseLocalSubtitleFile(raw);
    if (parsed.length === 0) {
      toast.error("Could not parse cues from that subtitle file (.srt, .vtt, .sbv, .lrc).");
      return;
    }
    ++videoReqRef.current;
    resetPendingTracks();
    setLoading(false);
    const cleanName = filename.replace(/\.[^.]+$/, "") || "Local Subtitle";
    if (!video || video.id === "local-sub") {
      setUndoStack([]);
      const lastEnd = parsed[parsed.length - 1]?.end ?? 0;
      setVideo({
        id: "local-sub",
        title: cleanName,
        author: "Local Subtitle Import",
        authorUrl: null,
        duration: Math.ceil(lastEnd),
        thumbnail: "",
        viewCount: null,
        likeCount: null,
        publishedAt: null,
        url: "",
        description: "",
        isLive: false,
        isUpcoming: false,
        formats: [],
        presets: [],
        captions: [],
        translationLanguages: [],
      });
    } else {
      setUndoStack((prev) => [...prev.slice(-19), baseCues]);
    }
    setOriginalCues(parsed);
    setBaseCues(parsed);
    setDeletedCueIds(new Set());
    setError(null);
    toast.success(`Loaded ${parsed.length} cues from ${filename}.`);
  }

  function applyFindReplace(find: string, replace: string): number {
    const result = findAndReplaceCues(baseCues, find, replace, {
      regex: searchRegex,
      caseSensitive: searchCaseSensitive,
    });
    if (result.error) {
      toast.error(result.error);
      return 0;
    }
    if (result.replacements === 0) {
      toast.info("No matches to replace.");
      return 0;
    }
    pushEdit(result.cues);
    toast.success(`Replaced ${result.replacements} occurrence${result.replacements === 1 ? "" : "s"}.`);
    return result.replacements;
  }

  function undoEdits() {
    if (!undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    setBaseCues(prev);
    toast.info("Undid last transcript edit.");
  }

  async function copyFormattedTranscript(format: "plain" | "timestamped" | "srt" | "vtt" | "json") {
    await copyTranscript(format, activeCues, (f) => {
      setCopiedFormat(f);
      setTimeout(() => setCopiedFormat(null), 2000);
    });
  }

  function downloadTranscriptFile(format: TranscriptDownloadFormat) {
    if (!video) return;
    if (format === "txt" || format === "srt" || format === "vtt" || format === "json") {
      downloadTranscriptExport(format, activeCues, video);
      return;
    }
    const stem = safeFilenameStem(video.title);
    if (format === "md") {
      const chapters = parseChapters(video.description, video.duration || undefined);
      downloadTextFile(cuesToMarkdown(activeCues, video, chapters), `${stem}.md`, "text/markdown;charset=utf-8");
      toast.success(`Saved ${stem}.md`);
      return;
    }
    if (format === "csv") {
      downloadTextFile(cuesToCsv(activeCues), `${stem}.csv`, "text/csv;charset=utf-8");
      toast.success(`Saved ${stem}.csv`);
      return;
    }
    if (format === "ass") {
      downloadTextFile(cuesToAss(activeCues, video.title), `${stem}.ass`, "text/plain;charset=utf-8");
      toast.success(`Saved ${stem}.ass`);
      return;
    }
    if (format === "anki") {
      downloadTextFile(cuesToAnkiTsv(activeCues, video), `${stem}.anki.tsv`, "text/tab-separated-values;charset=utf-8");
      toast.success(`Saved ${stem}.anki.tsv`);
      return;
    }
    if (format === "html") {
      downloadTextFile(cuesToStandaloneHtml(activeCues, video), `${stem}.html`, "text/html;charset=utf-8");
      toast.success(`Saved ${stem}.html`);
      return;
    }
    if (format === "labels") {
      downloadTextFile(cuesToAudacityLabels(activeCues), `${stem}.labels.txt`, "text/plain;charset=utf-8");
      toast.success(`Saved ${stem}.labels.txt`);
      return;
    }
    if (format === "zip") {
      const chapters = parseChapters(video.description, video.duration || undefined);
      const zipped = zipSync({
        [`${stem}.srt`]: strToU8(cuesToSrt(activeCues)),
        [`${stem}.vtt`]: strToU8(cuesToVtt(activeCues)),
        [`${stem}.txt`]: strToU8(cuesToPlainText(activeCues)),
        [`${stem}.md`]: strToU8(cuesToMarkdown(activeCues, video, chapters)),
        [`${stem}.csv`]: strToU8(cuesToCsv(activeCues)),
        [`${stem}.ass`]: strToU8(cuesToAss(activeCues, video.title)),
        [`${stem}.lrc`]: strToU8(cuesToLrc(activeCues, video)),
        [`${stem}.anki.tsv`]: strToU8(cuesToAnkiTsv(activeCues, video)),
        [`${stem}.html`]: strToU8(cuesToStandaloneHtml(activeCues, video)),
        [`${stem}.labels.txt`]: strToU8(cuesToAudacityLabels(activeCues)),
        [`${stem}.json`]: strToU8(cuesToJson(activeCues)),
      });
      const blob = new Blob([new Uint8Array(zipped)], { type: "application/zip" });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `${stem}-subtitles.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
      toast.success(`Saved ${stem}-subtitles.zip (11 formats).`);
      return;
    }
    downloadTextFile(cuesToLrc(activeCues, video), `${stem}.lrc`, "text/plain;charset=utf-8");
    toast.success(`Saved ${stem}.lrc`);
  }

  function handleNleExport(formatId: NLEExportFormat) {
    if (video) {
      exportNleFile(formatId, activeCues, video, fps);
      setShowNleMenu(false);
    }
  }

  async function copyAiPrompt(template: (typeof AI_PROMPT_TEMPLATES)[0]) {
    if (video) {
      await copyAiPromptExport(template, activeCues, video, (id) => {
        setCopiedPromptId(id);
        setTimeout(() => setCopiedPromptId(null), 2500);
      });
    }
  }

  return (
    <TranscriptView
      urlInput={urlInput}
      setUrlInput={setUrlInput}
      loadVideoTranscript={loadVideoTranscript}
      loading={loading}
      samples={SAMPLE_PODCASTS}
      error={error}
      setError={setError}
      video={video}
      selectedLanguage={selectedLanguage}
      handleLanguageChange={handleLanguageChange}
      translationLanguages={translationLanguages}
      canTranslate={canTranslate}
      translateTo={translateTo}
      handleTranslateChange={handleTranslateChange}
      selectedTrack={selectedTrack}
      searchQuery={searchQuery}
      setSearchQuery={setSearchQuery}
      searchRegex={searchRegex}
      setSearchRegex={setSearchRegex}
      searchCaseSensitive={searchCaseSensitive}
      setSearchCaseSensitive={setSearchCaseSensitive}
      searchError={searchResult.error}
      searchMatchCount={searchResult.matchCount}
      readerMode={readerMode}
      setReaderMode={setReaderMode}
      copyFormattedTranscript={copyFormattedTranscript}
      copiedFormat={copiedFormat}
      downloadTranscriptFile={downloadTranscriptFile}
      cues={cues}
      deletedCueIds={deletedCueIds}
      toggleDeleteCue={toggleDeleteCue}
      excludeMatchingCues={excludeMatchingCues}
      keepOnlyMatchingCues={keepOnlyMatchingCues}
      restoreAllCues={restoreAllCues}
      editCueText={editCueText}
      cleanFillers={cleanFillers}
      autoPunctuate={autoPunctuate}
      formatSpeakers={formatSpeakers}
      autoWrapLines={autoWrapLines}
      shiftTiming={shiftTiming}
      lintReport={lintReport}
      diffSummary={diffSummary}
      readability={readability}
      silenceGaps={silenceGaps}
      entities={entities}
      applyRedaction={applyRedaction}
      importLocalSubtitle={importLocalSubtitle}
      applyFindReplace={applyFindReplace}
      canUndoEdits={undoStack.length > 0}
      undoEdits={undoEdits}
      secondaryLanguage={secondaryLanguage}
      handleSecondaryLanguageChange={handleSecondaryLanguageChange}
      loadingSecondary={loadingSecondary}
      seekTo={seekTo}
      handleNleExport={handleNleExport}
      copyAiPrompt={copyAiPrompt}
      copiedPromptId={copiedPromptId}
      loadingTranscript={loadingTranscript}
      filteredCues={filteredCues}
      activeCues={activeCues}
      excludedCount={stats.excludedCount}
      fps={fps}
      setFps={setFps}
      showNleMenu={showNleMenu}
      setShowNleMenu={setShowNleMenu}
      onOpenInDownloader={onOpenInDownloader}
      translatedTo={translatedTo}
      readingMinutes={stats.readingMinutes}
      playingTime={playingTime}
      stats={stats}
    />
  );
}
