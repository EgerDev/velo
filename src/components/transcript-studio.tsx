import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useEffectAction } from "@/lib/use-effect-action";
import { toast } from "@/lib/lazy-toast";
import { type ResolvedVideo } from "@/lib/youtube";
import { parseVideoId } from "@/lib/youtube-parse";
import { AI_PROMPT_TEMPLATES, type TranscriptCue } from "@/lib/transcript";
import { pickCaptionTrack, usePreferencesStore } from "@/lib/preferences-store";
import { parseChapters } from "@/lib/chapters";
import { downloadTextFile } from "@/lib/download-file";
import {
  analyzeTranscriptAnalytics,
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
  filterCuesAdvanced,
  findAndReplaceCues,
  formatSpeakerTurns,
  summarizeSubtitleLint,
  mergeBilingualCues,
  parseLocalSubtitleFile,
  redactTranscriptTracks,
  shiftCueTimings,
  type RedactOptions,
  type TranscriptSource,
} from "@/lib/transcript-tools";
import type { TranscriptDownloadFormat } from "@/components/transcript-props";
import { type NLEExportFormat } from "@/lib/nle-export";
import { fetchTranscript, resolveVideo } from "@/lib/resolve-video";
import { workspaceScope } from "@/lib/workspace-owner";
import { withMetadataCookies } from "@/lib/metadata-payload";
import { TranscriptView } from "@/components/transcript-view";
import {
  buildTranscriptZip,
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

function beginRequest(slot: RefObject<AbortController | null>) {
  slot.current?.abort();
  const owner = workspaceScope();
  const controller = new AbortController();
  slot.current = controller;
  return {
    signal: controller.signal,
    current: () => !controller.signal.aborted && workspaceScope() === owner,
  };
}

export function TranscriptStudio({ initialUrl = "", signedIn = false, preferredLang = null, onOpenInDownloader }: TranscriptStudioProps) {
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [video, setVideo] = useState<(ResolvedVideo & TranscriptSource) | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState<string>("");
  const [secondaryLanguage, setSecondaryLanguage] = useState<string>("");
  const [secondaryCues, setSecondaryCues] = useState<TranscriptCue[]>([]);
  const [pendingTrack, setPendingTrack] = useState<{ kind: "primary" | "secondary"; label: string } | null>(null);
  const loadingSecondary = pendingTrack?.kind === "secondary";
  const loadingTranscript = pendingTrack?.kind === "primary";
  // YouTube auto-translate target ("" = original). Kept across track changes;
  // a track that can't be translated just shows its original text.
  const [translateTo, setTranslateTo] = useState<string>("");
  const [translatedTo, setTranslatedTo] = useState<{ code: string; name: string } | null>(null);
  const [originalCues, setOriginalCues] = useState<TranscriptCue[]>([]);
  const [baseCues, setBaseCues] = useState<TranscriptCue[]>([]);
  const [undoStack, setUndoStack] = useState<{
    primary: TranscriptCue[];
    secondary?: { cues: TranscriptCue[]; request: number };
  }[]>([]);
  const [deletedCueIds, setDeletedCueIds] = useState<Set<number>>(new Set());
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
    return deletedCueIds.size ? cues.filter((cue) => !deletedCueIds.has(cue.id)) : cues;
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

  const lintReport = useMemo(() => summarizeSubtitleLint(activeCues), [activeCues]);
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

  const bootedRef = useRef(false);
  const metadata = useRef<AbortController | null>(null);
  // Only the latest track selection may commit. The displayed tracks and
  // their edit history stay intact until their replacement has arrived.
  const trackRequest = useRef<AbortController | null>(null);
  const secondaryReqRef = useRef(0);
  const draftDirty = useRef(false);
  const onDraftChange = useCallback((dirty: boolean) => { draftDirty.current = dirty; }, []);
  const edits = useRef({ primary: false, secondary: false });

  // Read the latest edits at commit time, including changes made while fetching.
  useLayoutEffect(() => {
    edits.current = {
      primary: undoStack.length > 0 || deletedCueIds.size > 0 || (baseCues !== originalCues && baseCues.length > 0),
      secondary: secondaryCues.length > 0 && undoStack.some((entry) => entry.secondary?.request === secondaryReqRef.current),
    };
  }, [undoStack, deletedCueIds, baseCues, originalCues, secondaryCues]);

  function confirmReplacement(secondaryOnly = false) {
    if (!draftDirty.current && !(secondaryOnly ? edits.current.secondary : edits.current.primary)) return true;
    return window.confirm(secondaryOnly
      ? "Changing the second track will discard its edits and any unfinished cue draft. Continue?"
      : "Replace this transcript? Your edits, exclusions and any unfinished cue draft will be lost.");
  }

  useLayoutEffect(() => () => {
    bootedRef.current = false;
    metadata.current?.abort();
    trackRequest.current?.abort();
  }, []);

  function cancelTrackLoad() {
    trackRequest.current?.abort();
    setPendingTrack(null);
  }

  function resetTracks() {
    ++secondaryReqRef.current;
    setSecondaryLanguage("");
    setSecondaryCues([]);
    setTranslatedTo(null);
  }

  function clearCues() {
    setOriginalCues([]);
    setBaseCues([]);
    setDeletedCueIds(new Set());
    setUndoStack([]);
    setShowNleMenu(false);
    setCopiedFormat(null);
    setCopiedPromptId(null);
  }

  async function loadVideoTranscript(targetUrl: string, initialLanguage?: string | null) {
    const cleanUrl = targetUrl.trim();
    if (!cleanUrl || !confirmReplacement()) return;

    const request = beginRequest(metadata);
    cancelTrackLoad();
    setVideo(null);
    setPlayingTime(null);
    setSelectedLanguage("");
    clearCues();
    setError(null);
    setLoading(true);
    resetTracks();
    try {
      const resolved = await resolveVideo({ signal: request.signal, data: withMetadataCookies(signedIn, { url: cleanUrl }) });
      if (!request.current()) return;
      setLoading(false);
      setVideo({ ...resolved, source: "youtube" });

      const wantedLang = initialLanguage && parseVideoId(cleanUrl) === resolved.id ? initialLanguage : null;
      const defaultTrack = pickCaptionTrack(
        resolved.captions ?? [], wantedLang, usePreferencesStore.getState().preferredCaptionLang,
      );
      if (!defaultTrack) {
        setError("No subtitle or transcript tracks found for this video.");
        return;
      }

      setSelectedLanguage(defaultTrack.vssId);
      await loadCaptionContent(resolved, defaultTrack.vssId, translateTo, true);
    } catch (err) {
      if (!request.current()) return;
      setError(err instanceof Error ? err.message : "Failed to load video transcripts.");
      setVideo(null);
    } finally {
      if (request.current()) setLoading(false);
    }
  }

  const loadInitialTranscript = useEffectAction(loadVideoTranscript);
  useEffect(() => {
    if (bootedRef.current || !initialUrl.trim()) return;
    bootedRef.current = true;
    loadInitialTranscript(initialUrl, preferredLang);
  }, [initialUrl, preferredLang, loadInitialTranscript]);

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

  async function loadCaptionContent(target: ResolvedVideo, vssId: string, tlang: string, initial = false) {
    const track = target.captions.find((c) => c.vssId === vssId);
    if (!track) return;
    const request = beginRequest(trackRequest);
    const wantTlang = tlang && track.translatable ? tlang : undefined;
    const label = target.translationLanguages?.find((lang) => lang.code === wantTlang)?.name ?? track.languageName;
    setPendingTrack({ kind: "primary", label });
    setError(null);
    try {
      const fetchCues = (translate: string | undefined) =>
        fetchTranscript({
          signal: request.signal,
          data: withMetadataCookies(signedIn, { id: target.id, vssId, languageCode: track.languageCode, tlang: translate }),
        });
      let res: Awaited<ReturnType<typeof fetchTranscript>>;
      try {
        res = await fetchCues(wantTlang);
      } catch (err) {
        if (!request.current()) return;
        // Only fall back when there is no working track to preserve.
        if (!wantTlang || (!initial && baseCues.length)) throw err;
        res = await fetchCues(undefined);
        if (request.current()) {
          toast.warning("YouTube refused the translation right now — showing the original text.");
        }
      }
      if (!request.current()) return;
      if (!initial && baseCues.length && !res.cues.length) {
        setError("The requested track has no captions.");
        return;
      }
      if (!initial && !confirmReplacement()) return;

      resetTracks();
      clearCues();
      setSelectedLanguage(vssId);
      setTranslateTo(res.translatedTo?.code ?? "");
      setOriginalCues(res.cues);
      setBaseCues(res.cues);
      setTranslatedTo(res.translatedTo);
    } catch (err) {
      if (!request.current()) return;
      setError(err instanceof Error ? err.message : "Could not fetch transcript text.");
    } finally {
      if (request.current()) setPendingTrack(null);
    }
  }

  async function handleSecondaryLanguageChange(vssId: string) {
    if (!video || !baseCues.length || vssId === selectedLanguage) return;
    if (vssId === secondaryLanguage) {
      cancelTrackLoad();
      return;
    }
    const track = video.captions.find((c) => c.vssId === vssId);
    if (vssId && !track) return;
    const request = beginRequest(trackRequest);
    setError(null);
    try {
      let next: TranscriptCue[] = [];
      if (track) {
        setPendingTrack({ kind: "secondary", label: track.languageName });
        const res = await fetchTranscript({
          signal: request.signal,
          data: withMetadataCookies(signedIn, { id: video.id, vssId, languageCode: track.languageCode }),
        });
        if (!request.current()) return;
        if (!res.cues.length) {
          setError("The second track has no captions.");
          return;
        }
        next = res.cues;
      }
      if (!confirmReplacement(true)) return;
      ++secondaryReqRef.current;
      setSecondaryLanguage(vssId);
      setSecondaryCues(next);
      if (track) toast.success(`Merged bilingual track: ${track.languageName}`);
    } catch {
      if (request.current()) setError("Couldn’t load the second caption track.");
    } finally {
      if (request.current()) setPendingTrack(null);
    }
  }

  function handleLanguageChange(vssId: string) {
    if (!video || (vssId === selectedLanguage && baseCues.length > 0)) return;
    void loadCaptionContent(video, vssId, translateTo);
  }

  function handleTranslateChange(code: string) {
    if (!video || code === translateTo) return;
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
    setUndoStack((prev) => [...prev.slice(-19), { primary: baseCues }]);
    setBaseCues(nextCues);
  }

  const editCueText = useCallback(
    (id: number, nextText: string) => {
      const clean = nextText.trim();
      if (!clean) return;
      setUndoStack((prev) => [...prev.slice(-19), { primary: baseCues }]);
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
    if (loading || loadingTranscript || loadingSecondary) {
      toast.info("Wait for both caption tracks to finish loading, then redact again.");
      return 0;
    }
    const { primary, translation, total } = redactTranscriptTracks(baseCues, secondaryCues, opts);
    if (total === 0) {
      toast.info("No matching PII or terms found to redact.");
      return 0;
    }
    const snapshot = { primary: baseCues, secondary: { cues: secondaryCues, request: secondaryReqRef.current } };
    setUndoStack((prev) => [...prev.slice(-19), snapshot]);
    setBaseCues(primary.cues);
    setSecondaryCues(translation.cues);
    const breakdown = secondaryCues.length
      ? ` (${primary.redactionCount} primary, ${translation.redactionCount} secondary)`
      : "";
    toast.success(`Redacted ${total} match${total === 1 ? "" : "es"}${breakdown}.`);
    return total;
  }

  function importLocalSubtitle(raw: string, filename: string) {
    const parsed = parseLocalSubtitleFile(raw);
    if (parsed.length === 0) {
      toast.error("Could not parse cues from that subtitle file (.srt, .vtt, .sbv, .lrc).");
      return;
    }
    if (!confirmReplacement()) return;
    metadata.current?.abort();
    cancelTrackLoad();
    resetTracks();
    setTranslateTo("");
    setLoading(false);
    const cleanName = filename.replace(/\.[^.]+$/, "") || "Local Subtitle";
    if (!video || video.source === "local") {
      setUndoStack([]);
      const lastEnd = parsed[parsed.length - 1]?.end ?? 0;
      setVideo({
        source: "local",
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
      setUndoStack((prev) => [...prev.slice(-19), { primary: baseCues }]);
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
    setBaseCues(prev.primary);
    if (prev.secondary?.request === secondaryReqRef.current) setSecondaryCues(prev.secondary.cues);
    toast.info("Undid last transcript edit.");
  }

  // A failed language change leaves the committed source and cues paired.
  const canExport = !loading && !pendingTrack && activeCues.length > 0;

  async function copyFormattedTranscript(format: "plain" | "timestamped" | "srt" | "vtt" | "json") {
    if (!canExport) return;
    await copyTranscript(format, activeCues, (f) => {
      setCopiedFormat(f);
      setTimeout(() => setCopiedFormat(null), 2000);
    });
  }

  function downloadTranscriptFile(format: TranscriptDownloadFormat) {
    if (!video || !canExport) return;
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
      const zipped = buildTranscriptZip(stem, activeCues, video, chapters);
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
    if (video && canExport) {
      exportNleFile(formatId, activeCues, video, fps);
      setShowNleMenu(false);
    }
  }

  async function copyAiPrompt(template: (typeof AI_PROMPT_TEMPLATES)[0]) {
    if (video && canExport) {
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
      originalCues={originalCues}
      baseCues={baseCues}
      applyRedaction={applyRedaction}
      importLocalSubtitle={importLocalSubtitle}
      applyFindReplace={applyFindReplace}
      canUndoEdits={undoStack.length > 0}
      undoEdits={undoEdits}
      secondaryLanguage={secondaryLanguage}
      handleSecondaryLanguageChange={handleSecondaryLanguageChange}
      loadingSecondary={loadingSecondary}
      pendingTrackLabel={pendingTrack?.label ?? null}
      cancelTrackLoad={cancelTrackLoad}
      onDraftChange={onDraftChange}
      canExport={canExport}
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
