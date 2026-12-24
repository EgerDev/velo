# Downloader Core Gaps Design

Date: 2026-12-17  
Spec status: implementation direction approved by the user's instruction “start with all”; detailed choices below are the builder's calls unless marked otherwise.

## Intent

Close the eight near-term feature gaps identified in `docs/feature-gap-research.md` without turning Velo into a multi-site downloader or media server. Velo remains a YouTube-focused, browser-first app with optional server-side yt-dlp/ffmpeg acceleration.

The work is too large for one safe commit, so it is implemented in vertical, independently useful phases. Every phase must ship working behavior with regression tests; no placeholder UI.

## Goals

1. Make the trimmer actually download time-range clips; make caption-only bulk items produce transcript files.
2. Use the imported YouTube session consistently for metadata, playlists, captions, private videos, Watch Later, and Liked videos.
3. Load complete playlists/channels with explicit limits and user selection rather than silently truncating at 50.
4. Make bulk downloading durable and useful: persistent queue state, duplicate archive/skipping, per-item control, and organized filenames.
5. Offer archival postprocessing where the server can do it honestly: embedded metadata/chapters/subtitles/thumbnails, chapter splitting, and SponsorBlock removal.
6. Package and expose the full browser extension; support mobile share-to-Velo where the PWA platform permits it.
7. Let users choose dubbed/original/descriptive audio tracks where YouTube exposes them.
8. Either provide real optional AI transcription/summarization or make the AI copy honestly scoped. Initial implementation chooses honest scoping unless a provider/key design is separately approved.

## Non-goals

- No “1,000+ sites” expansion.
- No TubeArchivist-style media server, comment index, or playback library.
- No automatic background downloading of every watched-channel upload.
- No cloud sync promise until server-side per-user storage exists.
- No unauthenticated public AI proxy or hidden model cost.

## Constraints

- Browser downloads are memory-constrained; large video ZIP bundles are not a safe default.
- File System Access API behavior varies by browser and requires user activation.
- Authenticated responses must never share anonymous metadata/cache entries across users.
- Cookies are credentials. They may be sent only to Velo's same-origin server endpoints and YouTube-bound extraction processes; never to pool SOCKS relays.
- Serverless/request time limits mean “unlimited” playlist/channel extraction still needs a user-visible safety limit.
- `AGENTS.md`: verification is `npm test && npm run typecheck && npm run lint && npm run build`; Grok PWA/branding chrome stays intact.

## Approaches considered

### A. Browser-first everything

Implement trimming, metadata editing, zip creation, and media postprocessing with ffmpeg.wasm/mediabunny in the browser.

- Advantage: works with the existing hybrid browser download path and keeps credentials client-side.
- Cost: very heavy memory/CPU use, poor 4K behavior, large implementation surface, unreliable mobile behavior.
- Rejected as the primary approach for archival/postprocessing features.

### B. Server-side yt-dlp pipeline for operations YouTube/ffmpeg already solve

Extend the existing yt-dlp server path for range downloads, embedding, SponsorBlock removal, and chapter splitting; keep browser hybrid download as the fallback for normal full-file saves.

- Advantage: uses proven ffmpeg/yt-dlp behavior, streams files on the server, and fits the existing builder route/quota/proxy/cookie model.
- Cost: requires careful cache keys, quota behavior, and private-cookie handling; not every browser fallback can perform the same operation.
- Chosen for clipping and archival postprocessing.

### C. Incremental metadata/auth plumbing through existing server functions

Add an optional `cookies` payload to existing server functions, parse it with `metadataSessionOptions`, pass it into Innertube, and disable/per-user-scope caches for authenticated responses.

- Advantage: small, backward-compatible change using an existing intended seam.
- Cost: touches several call sites and must be careful not to leak user-specific data through shared caches.
- Chosen.

### D. Local-first bulk durability and archive

Persist queue metadata and download archive in browser storage per account owner; restore interrupted items as ready rather than pretending incomplete files can resume. Add skip/redownload semantics.

- Advantage: honest in a browser app and useful without a server database migration.
- Cost: not cross-device sync. Copy must say local/browser unless server sync is later built.
- Chosen for the first durable implementation.

### E. Full AI transcription now

Send extracted audio to a hosted transcription model.

- Advantage: matches Otter/Descript-style competitors.
- Cost: provider choice, key custody, cost, privacy, chunking, long-file limits, and user consent are product decisions; doing it silently would be irresponsible.
- Deferred. The immediate implementation will rename/copy-scope the current feature as caption export + external AI prompts unless the user separately approves a provider design.

## Phased implementation order

### Phase 1 — complete self-contained promises

- Real server-side range downloads through the existing builder/yt-dlp path.
- Trimmer “Download clip” action with exact start/end validation and no fake fallback to full downloads.
- Caption-only bulk items produce `.txt`, `.srt`, `.vtt`, `.json`, and a manifest in a ZIP.
- Package the existing full browser extension alongside the session extension and expose both downloads.
- Add PWA `share_target` into the generated manifest without changing Grok branding chrome.

### Phase 2 — authenticated ingestion

- Optional cookie payload on resolve/search/playlist/transcript server functions.
- Authenticated Innertube clients for signed-in lookups; no global cache reuse for authenticated playable/caption data.
- Watch Later and Liked ingestion through the authenticated YouTube library.
- Private/member videos fail only after the authenticated path has actually been tried.

### Phase 3 — bulk/playlist scale

- Playlist continuation with a visible item limit and honest partial state.
- Channel URL expansion through uploads/videos feed.
- Selection checkboxes/ranges and per-item preset overrides.
- Persistent bulk queue metadata; interrupted active downloads return to `ready` on reload.
- Download archive and duplicate skipping with explicit redownload.
- Filename templates/tokens and playlist numbering in generated names/ZIP paths.

### Phase 4 — archival postprocessing

- Optional metadata/chapter embedding in server-side downloads.
- Optional subtitle embedding or sidecar inclusion where container support is real.
- SponsorBlock removal as an explicit server-side postprocess.
- Split-chapters output packaged honestly (likely ZIP) rather than pretending one response is one file.

### Phase 5 — audio tracks and AI scope

- Preserve exact yt-dlp audio format ids (`140-0`, `140-1`, …) through resolution, preset construction, and server download selectors.
- Add original/dub/auto-dub/descriptive selection UI.
- Rename AI copy honestly or implement a separately approved BYOK/server transcription design.

## Initial copy decisions

- “Subtitles Only (export script)” becomes “Subtitles Only (ZIP)” once implemented.
- “Higher caps & synced history” must not claim sync while history is browser-local.
- The trimmer copy must distinguish exact keyframe cuts from fast stream-copy cuts if both are ever offered; initial implementation uses `--force-keyframes-at-cuts` for accuracy.

## Test strategy

- Pure argument builders and validators get node tests first (`ytdlpArgv`, section validation, archive keys, queue persistence serialization, playlist pagination helpers).
- Server schema/behavior tests use existing node test style where possible; no live YouTube calls in tests.
- Component integration is kept thin; most behavior belongs in testable lib modules.
- Every production change starts with a failing test, watched red before implementation.
