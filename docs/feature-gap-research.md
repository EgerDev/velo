# Velo feature-gap research

Date: 2026-12-17  
Scope: research only — no product behavior changes. This compares Velo's verified implementation with primary-source documentation for downloader, archival, capture, and transcription competitors.

## Method

1. Inventoried Velo from the implementation, not marketing copy.
2. Compared it with primary documentation for yt-dlp, MeTube, cobalt, 4K Video Downloader Plus, Downie, NewPipe, TubeArchivist, OpenAI, AssemblyAI, Descript, and Otter.
3. Ranked gaps by user value and fit with Velo's existing browser-first plus optional server-side yt-dlp architecture.

## Velo's current baseline

Velo already has a strong YouTube-focused foundation:

- Single-video resolution, quality presets up to 8K, codec-aware choices, search, batch URL loading, and queue concurrency/stagger controls.
- Multiple download paths, browser muxing, ffmpeg.wasm audio conversion, loudness/cover-art tooling, sidecars, and NLE marker exports.
- Caption extraction in many formats, searchable cue UI, transcript language preference handling, and copyable AI prompt templates.
- YouTube chapters and SponsorBlock segment display/export.
- A cookie vault/session-sync extension path for restricted downloads, plus proxy health tooling.
- A Chrome extension source tree with in-page buttons, context menus, a persistent capture queue, and transcript UI.
- A browser-local channel watch list and Atom-feed based new-upload detection.

The main pattern in the findings below is not a lack of ideas. It is that several advertised workflows stop one step before completion: the trimmer copies a command instead of clipping, cookies authenticate downloads but not all metadata/caption paths, transcript bulk mode exports a shell script instead of transcripts, and the fuller extension exists but is not packaged by the web app.

## Competitor baseline from primary sources

| Product | Relevant baseline | Primary sources |
|---|---|---|
| yt-dlp | Very broad site support; output templates; download archives; metadata/subtitle/thumbnail/chapter embedding; split chapters; SponsorBlock removal; sections/ranges; authenticated feeds such as Watch Later/subscriptions/history/favorites; channel downloads. | [README](https://github.com/yt-dlp/yt-dlp/blob/master/README.md), [supported sites](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) |
| MeTube | Web UI over yt-dlp; server-side downloads; playlist/channel support; subscriptions that automatically queue new uploads; per-download folder/quality/format choices; output templates; split-by-chapters; SponsorBlock option; subtitle/audio tagging options. | [README](https://github.com/alexta69/metube/blob/master/README.md), [subscriptions](https://github.com/alexta69/metube/wiki/Subscriptions), [output templates](https://github.com/alexta69/metube/wiki/Output-templates), [main options](https://github.com/alexta69/metube/blob/master/app/main.py) |
| cobalt | Simple paste-link UX but broad multi-service support across YouTube, TikTok, Vimeo, SoundCloud, Twitch clips, X/Twitter, Reddit, Instagram, and others; API auth/rate-limit model. | [API README/service table](https://raw.githubusercontent.com/imputnet/cobalt/main/api/README.md), [API docs](https://github.com/imputnet/cobalt/blob/main/docs/api.md) |
| 4K Video Downloader Plus | Full playlists/channels/search results; Watch Later/Liked/private playlists; in-app subscriptions; subtitles for videos/playlists/channels; dubbed/multi-language audio selection; duplicate skipping, playlist numbering/subdirectories, `.m3u` generation, Smart Mode output defaults. | [product page](https://www.4kdownload.com/products/videodownloader-42), [feature comparison](https://www.4kdownload.com/buy/videodownloader-8), [dubbed-audio workflow](https://www.4kdownload.com/blog/2025/04/03/new-4k-video-downloader-plus-features-to-try/), [advanced output management](https://www.4kdownload.com/blog/2024/03/20/4k-video-downloader-plus-advanced-features/) |
| Downie | 1,000+ sites; browser extensions for one-click/right-click capture; subtitles downloaded alongside video; postprocessing including MP4/audio extraction/custom scripts; iCloud history sync to avoid duplicates; user-guided extraction for unsupported sites. | [product page](https://software.charliemonroe.net/downie/), [extensions](https://software.charliemonroe.net/help/downie/?article=extensions), [postprocessing](https://software.charliemonroe.net/help/downie/?article=postprocessing), [subtitles](https://software.charliemonroe.net/help/downie/?article=subtitles) |
| NewPipe | Local subscriptions, custom feed, new-upload notifications, local playlists/history, background/popup playback, offline video/audio/captions choices. | [feature page](https://newpipe.net/), [notification release notes](https://newpipe.net/blog/pinned/release/newpipe-0.23.0/) |
| TubeArchivist | YouTube archival media server: subscriptions, scheduled rescans, download queue, metadata/subtitle/comment indexing, full-text search, watched state, playback, notification integrations. | [README](https://github.com/tubearchivist/tubearchivist/blob/master/README.md), [docs](https://docs.tubearchivist.com/) |
| AI transcription tools | Actual speech-to-text, speaker labels/diarization, timestamps, chapters, summaries, searchable transcripts, filler-word/chapter editing. Otter specifically supports imported YouTube media plus AI Summary/Chat/speaker detection. | [OpenAI speech-to-text](https://developers.openai.com/api/docs/guides/speech-to-text), [AssemblyAI diarization](https://www.assemblyai.com/docs/pre-recorded-audio/label-speakers), [AssemblyAI summarization](https://www.assemblyai.com/docs/speech-understanding/summarization), [Descript transcription](https://help.descript.com/script-editing/automatic-transcription), [Descript speaker detection](https://help.descript.com/script-editing/speaker-detection), [Otter YouTube transcription](https://otter.ai/summarize-youtube-video) |

## Verified Velo evidence

- Playlist expansion is capped at the first 50 entries in `resolveYoutubePlaylist`; there is no continuation path. See `src/lib/youtube.server.ts:165-187`.
- Live streams and premieres are rejected rather than scheduled/recorded. See `src/lib/youtube.server.ts:50-55`.
- `getClient(session)` can create an authenticated Innertube client, but normal video/playlist/search resolution calls `getClient()` without a session; captions and stream-url resolution do the same. See `src/lib/youtube-client.server.ts:44-62`, `src/lib/youtube.server.ts:39,169`, `src/lib/youtube-captions.server.ts`, and `src/lib/youtube-stream.server.ts`.
- `WL`/`LL` playlist IDs are explicitly rejected. See `src/lib/youtube-parse.ts`.
- Every bulk item opens its own save operation and filename from its title; there is no shared output directory, naming template, playlist numbering, or collision policy. See `src/lib/bulk-process.ts:38-64`.
- The bulk queue is held in component memory and intentionally stops when the component unmounts. It is not a persistent/resumable download manager. See `src/components/bulk-downloader.tsx:60-81,120-125`.
- Bulk transcript items are explicitly skipped by workers and described as export-only. See `src/lib/bulk-queue-run.ts:28-43`.
- Bulk item UI exposes status and remove only — no per-item quality/audio/language/subtitle overrides, selective checkboxes, or retry/edit actions. See `src/components/bulk-queue-item.tsx:5-101`.
- The trimmer says it extracts slices without downloading the whole stream, but its only action is copying a yt-dlp command. See `src/components/video-panel.tsx:1743-1850`.
- SponsorBlock segments can be previewed, copied into the trim range, or exported as editor markers; they are not removed automatically in a download/postprocess. See `src/components/video-panel.tsx:1442-1494`.
- Browser muxing combines audio/video and writes the resulting blob, but does not embed captions, chapters, thumbnails, or rich metadata. See `src/lib/mux-client.ts:12-81` and `src/lib/download-client.ts:118-140`.
- Multi-track audio variants are deliberately collapsed back to one track per bare itag, so users cannot choose original/dubbed/descriptive language tracks even though the code detects those labels. See `src/lib/ytdlp-formats.ts:82-108`.
- AI templates are copied to the clipboard; Velo does not itself transcribe audio or run summaries. See `src/lib/transcript.ts:247-347` and `src/lib/transcript-export.ts:80-94`.
- History is browser-local and capped at 40 items, while the command palette advertises “Higher caps & synced history.” See `src/lib/history-store.ts:37-41` and `src/components/command-palette.tsx:93-96`.
- Channel-watch state is explicitly browser-only and manually refreshed; there are no notifications or automatic queueing. See `src/components/watch-panel.tsx:180-184`.
- The generated PWA manifest has no `share_target`, so installed mobile users cannot share a YouTube URL directly into Velo. See `scripts/grok-pwa-shared.mjs:160-182`.
- The rich Chrome extension exists under `extension/`, but the build packaging script only packages `extensions/velo-session`. Compare `extension/README.md:7-24` with `scripts/package-velo-extension.mjs`.

## Ranked gaps and recommendations

### Tier 1 — finish workflows Velo already promises

1. **Real clipping/cutting, not command copying** — highest priority. Add actual range downloads/cuts from the trimmer, chapter clipping, optional split-by-chapters output, and optional SponsorBlock removal. Impact: very high; fit: very high because yt-dlp/ffmpeg, chapter data, SponsorBlock data, and the trim UI already exist. Effort: medium.
2. **End-to-end authenticated access** — thread the vault/session through metadata resolution, playlists, captions, and search where user-specific access matters; add Watch Later/Liked/private playlist ingestion. Cache authenticated metadata per user, never globally. Impact: very high for the users the cookie vault is built for; fit: very high. Effort: medium.
3. **Hands-off, durable bulk downloads** — provide one shared destination directory or one ZIP/bundle output; avoid repeated save pickers; persist queue state; support resume after reload/mode switch; add per-item overrides and selective item controls; make transcript-only items produce real transcript files. Impact: very high; fit: high. Effort: medium-to-large because browser file-system behavior varies.
4. **Ship the full capture surface** — package/link the rich `extension/` browser extension, unify it with the session-cookie extension, and add mobile/PWA share handling where platform constraints allow. Impact: high; fit: high because much of the extension already exists. Effort: small-to-medium.
5. **Make account synchronization honest** — either sync history/watchlist/preferences server-side per account or remove copy implying synchronization. A download archive should not depend on the current 40-item local history. Impact: medium-high; fit: medium. Effort: medium.

### Tier 2 — downloader table stakes

6. **Full playlist/channel/search-result ingestion** — continuation beyond 50 items, channel URL expansion, item ranges/checkboxes/filters, backlog estimates, and optional search-result queueing. Impact: very high for bulk users; fit: high. Effort: medium.
7. **Download archive and duplicate skipping** — maintain a durable per-user/per-browser archive of video ID + preset/audio language/output variant; default to skip, with explicit redownload. This is standard in yt-dlp/4KVD/Downie-style workflows. Impact: high; fit: high. Effort: small-to-medium.
8. **Output organization and naming templates** — channel/playlist folders, playlist index/count, author/date/title tokens, sanitization/collision behavior, optional `.m3u`/manifest output. Impact: high; fit: high. Effort: medium.
9. **Embedded archival metadata** — embed or consistently sidecar video metadata, chapters, thumbnails, and subtitles. Velo already does this partially for audio but not for video downloads. Impact: high for archival/editing; fit: medium-high. Effort: medium.
10. **Audio-track language selection** — preserve yt-dlp's full track identifiers and expose original/dub/auto-dub/descriptive language choices instead of collapsing variants to one itag. Impact: medium-high and a visible 4KVD feature; fit: medium-high. Effort: medium.
11. **Real AI transcription/summarization or clearer positioning** — either implement optional BYOK/server transcription for uncaptioned videos plus summaries/speaker labels, or rename/reposition the AI tab as caption-export prompt tooling. Impact: high for transcript users; fit: medium because cost/privacy/model-provider decisions are significant. Effort: medium-to-large.
12. **Batch transcript capture** — produce `.srt/.vtt/.txt/.json` per playlist/bulk item and package them as a ZIP/manifest rather than only generating a yt-dlp shell script. Impact: high for researcher/editor workflows; fit: high. Effort: small-to-medium. This can ship before the full durable download manager.

### Tier 3 — strategic additions, not immediate table stakes

13. **Subscription automation** — convert channel watch into synced subscriptions with notifications and optional auto-queueing. Auto-downloading every new upload is a bigger product/security/resource commitment than merely notifying. Impact: high for archivists; fit: medium. Effort: large.
14. **Resume/restart large downloads and stream-to-disk behavior** — reduce dependence on memory-held blobs and support resumable/interrupted downloads where browser APIs permit. Impact: high for 4K/8K; fit: medium-low in a pure browser app. Effort: large.
15. **Live stream/premiere capture** — schedule and record active streams from the start or capture them when they end. Impact: medium; fit: medium-low. Effort: large.
16. **Multi-site support** — cobalt/Downie/yt-dlp/4KVD compete on breadth, but Velo's current brand and UX are YouTube-specific. Treat this as a strategic expansion, not a missing core feature. If pursued, start with a small set of adjacent services rather than “thousands of sites.”
17. **Archive library/index/search/comments** — TubeArchivist territory. Valuable for a media-server product, but likely scope creep unless Velo intentionally becomes an archive manager.
18. **Public API/webhooks/CLI** — useful for automation and integrations, but premature until the core browser/download model is settled.

## Recommended near-term order

1. Real trimming/chapter cutting + batch transcript files.
2. Authenticated metadata/private feeds end-to-end.
3. Durable bulk queue with shared destination/ZIP and transcript outputs.
4. Full playlist/channel continuation and selection UI.
5. Download archive + duplicate skipping.
6. Output folders/naming templates + embedded metadata/subtitles.
7. Ship/unify browser extension + mobile share capture.
8. Audio-track selection and optional real AI transcription.

## Explicitly not recommended right now

- Do not chase “1,000+ sites” before fixing Velo's YouTube core.
- Do not build a TubeArchivist-style media server unless the product direction changes.
- Do not promise cloud sync until server-side per-user storage exists.
- Do not label prompt-copying as built-in AI transcription or summarization.
