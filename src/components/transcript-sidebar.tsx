import { useTextCopy } from "@/components/use-text-copy";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { useMemo, useState, type FormEvent } from "react";
import { Check, Copy, Plus, Sparkles, SplitSquareHorizontal, Trash2 } from "lucide-react";
import { toast } from "@/lib/lazy-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AI_PROMPT_TEMPLATES, cuesToPlainText } from "@/lib/transcript";
import { chunkTranscriptForPrompts } from "@/lib/transcript-tools";
import { renderCustomPrompt, useCustomPromptsStore } from "@/lib/prompt-store";
import { formatDuration } from "@/lib/youtube";
import type { TranscriptViewProps } from "@/components/transcript-props";

export function TranscriptSidebar(props: TranscriptViewProps) {
  const {
    video,
    selectedLanguage,
    handleLanguageChange,
    secondaryLanguage,
    handleSecondaryLanguageChange,
    translationLanguages,
    canTranslate,
    translateTo,
    handleTranslateChange,
    selectedTrack,
    playingTime,
  } = props;

  if (!video?.url) return null;
  const secondTrack = video.captions.find((track) => track.vssId === secondaryLanguage);

  return (
    <div className="min-w-0 space-y-3 lg:col-span-5">
      {/* Synchronized Player */}
      <div className="panel overflow-hidden">
        <div className="relative aspect-video w-full max-h-[max(200px,30dvh)] bg-black/60">
          <iframe
            key={`studio-player-${video.id}`}
            id="transcript-studio-iframe"
            title={`Transcript Player ${video.title}`}
            src={`https://www.youtube-nocookie.com/embed/${video.id}?autoplay=0&rel=0&enablejsapi=1`}
            className="size-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
        <p className="sr-only" role="status">
          {playingTime != null ? `Jumped to ${formatDuration(playingTime)}` : "Select a cue to jump to its timestamp."}
        </p>
      </div>

      {/* Language Switcher + Bilingual Dual-Track Merger */}
      {video.captions.length > 0 && (
        <div className="panel p-3 space-y-1">
          <div className="space-y-2">
            <label htmlFor="transcript-sidebar-transcript" className="sr-only">
              Transcript language
            </label>
            <select
              id="transcript-sidebar-transcript"
              aria-label="Transcript language"
              value={selectedLanguage}
              onChange={(e) => handleLanguageChange(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs font-medium text-fg focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer"
            >
              {video.captions.map((cap) => (
                <option key={cap.vssId} value={cap.vssId}>
                  {cap.languageName} {cap.kind === "asr" ? "(Auto-Generated ASR)" : "(Human Verified)"}
                </option>
              ))}
            </select>
          </div>

          {props.pendingTrackLabel && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span role="status">Loading {props.pendingTrackLabel}…</span>
              {props.cues.length > 0 && (
                <Button size="sm" variant="ghost" className="min-h-11" onClick={props.cancelTrackLoad}>
                  Cancel
                </Button>
              )}
            </div>
          )}
          {props.error && props.cues.length > 0 && (
            <div role="alert" className="flex flex-col items-start pt-2 text-sm text-danger wrap-anywhere">
              {props.error} Your current transcript is unchanged.
              <Button size="sm" variant="outline" className="mt-2 min-h-11" onClick={() => props.setError(null)}>
                Dismiss
              </Button>
            </div>
          )}
          {video.captions.length > 1 || translationLanguages.length > 0 ? (
            <details>
              <summary className="cursor-pointer py-3 text-sm text-muted hover:text-fg">
                {secondTrack || props.translatedTo
                  ? [props.translatedTo?.name, secondTrack?.languageName].filter(Boolean).join(" + ")
                  : "More language options"}
              </summary>
              <div className="space-y-3">
                {video.captions.length > 1 ? (
                  <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                    <label
                      htmlFor="transcript-bilingual"
                      className="flex items-center justify-between text-xs font-semibold text-fg"
                    >
                      <span className="flex items-center gap-1.5">
                        <SplitSquareHorizontal className="size-3.5 text-accent" />
                        Second language
                      </span>
                    </label>
                    <select
                      id="transcript-bilingual"
                      value={secondaryLanguage}
                      disabled={!props.cues.length}
                      onChange={(e) => handleSecondaryLanguageChange(e.target.value)}
                      className="min-h-11 w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs font-medium text-fg focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer disabled:opacity-50"
                    >
                      <option value="">Off — single language</option>
                      {video.captions
                        .filter((cap) => cap.vssId !== selectedLanguage)
                        .map((cap) => (
                          <option key={cap.vssId} value={cap.vssId}>
                            + Overlay {cap.languageName}
                          </option>
                        ))}
                    </select>
                    <p className="text-[11px] leading-snug text-subtle">
                      Show a second language below each line and include it in exports.
                    </p>
                  </div>
                ) : null}

                {translationLanguages.length > 0 ? (
                  <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                    <label
                      htmlFor="transcript-translate"
                      className="flex items-center justify-between text-xs font-semibold text-fg"
                    >
                      <span>Auto-translate</span>
                      <span className="font-mono text-[10px] font-medium uppercase tracking-wide text-subtle">
                        free · {translationLanguages.length} languages
                      </span>
                    </label>
                    <select
                      id="transcript-translate"
                      value={canTranslate ? translateTo : ""}
                      disabled={!canTranslate}
                      onChange={(e) => handleTranslateChange(e.target.value)}
                      className="min-h-11 w-full rounded-lg border border-border bg-elevated px-3 py-2 text-xs font-medium text-fg focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <option value="">Off — original {selectedTrack?.languageName ?? "text"}</option>
                      {translationLanguages.map((lang) => (
                        <option key={lang.code} value={lang.code}>
                          {lang.name}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] leading-snug text-subtle">
                      {canTranslate
                        ? "YouTube's own machine translation — exports and copied prompt bundles use the translated text."
                        : "This track can't be auto-translated by YouTube; pick another."}
                    </p>
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function TranscriptPrompts(props: TranscriptViewProps) {
  const { video, copyAiPrompt, copiedPromptId, activeCues } = props;
  const customPrompts = useCustomPromptsStore((s) => s.prompts);
  const addCustomPrompt = useCustomPromptsStore((s) => s.add);
  const removeCustomPrompt = useCustomPromptsStore((s) => s.remove);

  const [showNewPrompt, setShowNewPrompt] = useState(false);
  const [promptName, setPromptName] = useState("");
  const [promptBody, setPromptBody] = useState("");
  const { copy, copiedKey: copiedLocalId, fallback } = useTextCopy(activeCues);

  const plainText = useMemo(() => cuesToPlainText(activeCues), [activeCues]);
  const chunks = useMemo(() => chunkTranscriptForPrompts(plainText, 12000), [plainText]);

  if (!video) return null;

  function handleSaveCustomPrompt(e: FormEvent) {
    e.preventDefault();
    if (!promptName.trim() || !promptBody.trim()) {
      toast.error("Provide both a template name and prompt instructions.");
      return;
    }
    addCustomPrompt({ name: promptName, description: "Saved custom prompt", body: promptBody });
    setPromptName("");
    setPromptBody("");
    setShowNewPrompt(false);
    toast.success("Custom prompt saved.");
  }

  return (
    <details className="panel px-4 py-1 sm:px-5">
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">
        <Sparkles className="mx-2 inline size-4 text-accent" />
        Prompt templates
      </summary>
      <fieldset
        disabled={!props.canExport}
        className="min-w-0 pb-4 space-y-3 disabled:opacity-60"
      >
        {fallback}
        <p className="text-sm text-muted">Copy a prompt with this transcript to use in ChatGPT, Claude or Grok.</p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          {AI_PROMPT_TEMPLATES.map((tmpl) => (
            <button
              key={tmpl.id}
              type="button"
              onClick={() => void copyAiPrompt(tmpl)}
              className={cn(
                "flex flex-col items-start p-3 rounded-xl border transition-interactive text-left group cursor-pointer",
                copiedPromptId === tmpl.id
                  ? "border-success/50 bg-success/10 text-success"
                  : "border-border/80 bg-elevated/40 hover:bg-elevated hover:border-accent/40 text-fg",
              )}
            >
              <div className="flex items-center justify-between w-full">
                <span className="text-xs font-semibold">{tmpl.name}</span>
                {copiedPromptId === tmpl.id ? (
                  <Check className="size-3.5 text-success" />
                ) : (
                  <Copy className="size-3 text-subtle group-hover:text-fg transition-colors" />
                )}
              </div>
              <p className="mt-1 text-[11px] text-muted line-clamp-2 leading-snug">{tmpl.description}</p>
            </button>
          ))}
        </div>

        {/* Custom Prompts */}
        <div className="border-t border-border/60 pt-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-subtle">
              Custom templates ({customPrompts.length})
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 gap-1 px-2 text-xs text-accent"
              onClick={() => setShowNewPrompt((v) => !v)}
            >
              <Plus className="size-3" />
              New template
            </Button>
          </div>

          {showNewPrompt ? (
            <form onSubmit={handleSaveCustomPrompt} className="space-y-2 rounded-lg border border-border bg-elevated/50 p-2.5 text-xs">
              <input
                type="text"
                aria-label="Template name" value={promptName}
                onChange={(e) => setPromptName(e.target.value)}
                placeholder="Template name (e.g. Anki Flashcards)"
                className="h-8 w-full rounded border border-border bg-surface px-2 text-xs text-fg"
              />
              <textarea
                rows={3}
                aria-label="Prompt instructions" value={promptBody}
                onChange={(e) => setPromptBody(e.target.value)}
                placeholder="Instructions… Supports {title}, {author}, {url}, {transcript}"
                className="w-full rounded border border-border bg-surface p-2 text-xs text-fg"
              />
              <div className="flex justify-end gap-1.5">
                <Button type="button" variant="ghost" size="sm" className="min-h-11 text-xs" onClick={() => setShowNewPrompt(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" className="min-h-11 text-xs">
                  Save template
                </Button>
              </div>
            </form>
          ) : null}

          {customPrompts.length > 0 ? (
            <div className="space-y-1.5">
              {customPrompts.map((cp) => (
                <div
                  key={cp.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-elevated/40 px-2.5 py-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => {
                      const rendered = renderCustomPrompt(cp, {
                        title: video.title,
                        author: video.author,
                        url: video.url,
                        transcript: plainText,
                      });
                      void copy(cp.id, rendered, `Copied "${cp.name}" with transcript.`);
                    }}
                    className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <span className="font-medium text-fg truncate">{cp.name}</span>
                    {copiedLocalId === cp.id ? (
                      <Check className="size-3.5 text-success shrink-0" />
                    ) : (
                      <Copy className="size-3 text-subtle shrink-0" />
                    )}
                  </button>
                  <ConfirmAction question={`Delete the prompt “${cp.name}”?`} onConfirm={() => removeCustomPrompt(cp.id)}>
                    <button
                      type="button"
                      aria-label={`Delete ${cp.name}`}
                      className="grid size-11 shrink-0 place-items-center rounded-lg text-subtle hover:text-danger cursor-pointer"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </ConfirmAction>
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {/* Long-Transcript Token Chunker */}
        {chunks.length > 1 ? (
          <div className="border-t border-border/60 pt-3 space-y-2">
            <p className="font-mono text-[10px] uppercase tracking-wider text-subtle">
              Long-transcript chunker ({chunks.length} parts · ~12k chars each)
            </p>
            <div className="flex flex-wrap gap-1.5">
              {chunks.map((chunk) => {
                const key = `chunk-${chunk.index}`;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      const header = `[Part ${chunk.index}/${chunk.total} — ${video.title}]\n\n`;
                      void copy(key, header + chunk.text, `Copied Part ${chunk.index}/${chunk.total} (~${chunk.approxTokens} tokens).`);
                    }}
                    className={cn(
                      "min-h-11 rounded-lg border px-2.5 py-1 font-mono text-xs transition-colors cursor-pointer",
                      copiedLocalId === key
                        ? "border-success/50 bg-success/10 text-success"
                        : "border-border bg-elevated/60 text-muted hover:text-fg hover:border-accent/40",
                    )}
                  >
                    Part {chunk.index}/{chunk.total} · ~{chunk.approxTokens}t
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </fieldset>
    </details>
  );
}
