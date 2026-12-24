# Downloader Core Gaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Close the near-term feature gaps in `docs/feature-gap-research.md` in independently shippable phases.

**Architecture:** Extend the existing browser-first app at intentional seams: server-side yt-dlp for operations requiring ffmpeg/exact cutting, server-function cookie plumbing for authenticated metadata, browser storage for honest local durability, and pure lib modules for testable naming/archive/pagination behavior.

**Tech Stack:** TypeScript, React, TanStack Start server functions/routes, youtubei.js, yt-dlp + ffmpeg, zod, node:test, fflate.

**Spec:** `docs/superpowers/specs/2026-12-17-downloader-core-gaps-design.md`

## Global Constraints

- Verify with `npm test && npm run typecheck && npm run lint && npm run build`.
- No production code without a failing test first.
- No live YouTube/network dependency in unit tests.
- Cookies are credentials: same-origin server endpoints and YouTube extraction only; never pool SOCKS relays.
- Authenticated metadata/captions must not use anonymous global cache entries.
- Do not hide or alter Grok branding chrome; adding standard PWA fields is allowed.
- No placeholder UI: every exposed control must perform the promised operation.

## Review Focus

- A private/member-only video looked up by one signed-in user must not be cached for or leaked to another user.
- A clipped download must never silently fall back to the full video when the clipping path fails.
- An interrupted batch reload must not claim a partially saved browser blob is resumable.
- A playlist exactly at/over continuation boundaries must not duplicate or drop items.
- A transcript ZIP must remain valid when titles contain slashes, Unicode, or duplicate names.

---

### Task 1: Server-side clip support in yt-dlp arguments

**Files:**
- Modify: `src/lib/ytdlp-auth.ts`
- Modify: `src/lib/ytdlp-auth.test.ts`
- Modify: `src/lib/ytdlp.server.ts`

**Interfaces:**
- Produces: `ytdlpArgv(opts: { sections?: { start: number; end: number } ; ... })` includes `--download-sections` and `--force-keyframes-at-cuts` when `sections` is present.
- Produces: `downloadWithYtdlp(opts: { sections?: { start: number; end: number }; ... })`.

- [x] **Step 1: Write the failing test**

In `src/lib/ytdlp-auth.test.ts`, assert that a valid `{start: 15, end: 75}` adds `--download-sections`, `*00:15-01:15`, and `--force-keyframes-at-cuts`, while no sections preserves the current argv shape.

- [x] **Step 2: Run test to verify it fails**

Run: `node scripts/run-ts-tests.mjs src/lib/ytdlp-auth.test.ts` (or the repo's exact single-file test equivalent; if unsupported, run `npm test`).
Expected: FAIL because `sections` is not represented.

- [x] **Step 3: Implement section-aware argv**

Add a small validated `MediaSections` type, thread it through `ytdlpArgv`, `runClient`, `muxOne`, and `downloadWithYtdlp`. Use `formatYtdlpSection` from `src/lib/time-trimmer.ts`. Bypass public mux cache/coalescing for sectioned output.

- [x] **Step 4: Run tests to verify they pass**

Run: `npm test`.
Expected: PASS, including the new argv test.

- [x] **Step 5: Commit**

`git add src/lib/ytdlp-auth.ts src/lib/ytdlp-auth.test.ts src/lib/ytdlp.server.ts && git commit -m "feat: support server-side media sections"`

### Task 2: Expose clip downloads through `/api/builder`

**Files:**
- Modify: `src/routes/api/builder.ts`
- Modify: `src/lib/builder.server.ts`
- Create: `src/lib/clip-download.ts`
- Create: `src/lib/clip-download.test.ts`
- Modify: `src/lib/builder-download.ts`

**Interfaces:**
- Consumes: `downloadWithYtdlp({ sections })` from Task 1.
- Produces: POST `/api/builder` accepts optional `start`/`end` seconds and uses yt-dlp-only clipping when both are valid.
- Produces: client `downloadClipFile({ videoId, title, preset, start, end, signedIn, pendingSave, signal, onProgress })`.

- [x] **Step 1: Write failing tests**

Test request/body validation helpers: missing end, inverted range, negative start, and a valid centisecond range. Test the client clip filename contains the time range and never falls back to a full-video downloader.

- [x] **Step 2: Run tests red**
Expected: FAIL because the API/schema/client function do not exist.

- [x] **Step 3: Implement API and client path**

Extend the POST schema with optional finite nonnegative `start`/`end`; require both when either is present and enforce `end - start >= 1`. Pass sections through `streamBuilderDownload` to yt-dlp; when sections exist, skip direct Innertube plans. Implement `downloadClipFile` using only the server clipping route and `saveMediaBlob`; do not call hybrid/full-file fallbacks.

- [x] **Step 4: Run tests green**
Run: `npm test`.
Expected: PASS.

- [x] **Step 5: Commit**

`git add src/routes/api/builder.ts src/lib/builder.server.ts src/lib/clip-download.ts src/lib/clip-download.test.ts src/lib/builder-download.ts && git commit -m "feat: add clip download API path"`

### Task 3: Wire the trimmer to real clip downloads

**Files:**
- Modify: `src/components/video-panel.tsx`
- Modify: `src/components/home-single.tsx`
- Modify: `src/routes/index.tsx`
- Modify: `src/lib/home-actions.ts`

**Interfaces:**
- Consumes: `downloadClipFile` from Task 2.
- Produces: `onDownloadClip(range: { start: number; end: number })` from `VideoPanel` through `HomeSingle` to the download runner.

- [x] **Step 1: Write a failing integration-contract test**

A static/source test or pure function test proves the trimmer exposes a download action rather than only a clipboard action and that the runner passes the exact range object through unchanged.

- [x] **Step 2: Run red**
Expected: FAIL before the prop/control exists.

- [x] **Step 3: Implement the control and plumbing**

Add a “Download clip” button beside the existing copy command. It uses the selected preset, begins a save in the same user gesture, and reports progress through the existing download progress UI. Clipboard export remains as a secondary action. Clip failure must surface the clipping error and never invoke `downloadPresetFile`.

- [x] **Step 4: Run green plus typecheck**
Run: `npm test && npm run typecheck`.
Expected: PASS.

- [x] **Step 5: Commit**

`git add src/components/video-panel.tsx src/components/home-single.tsx src/routes/index.tsx src/lib/home-actions.ts && git commit -m "feat: download trimmer clips in app"`

### Task 4: Batch transcript ZIP export

**Files:**
- Create: `src/lib/transcript-batch.ts`
- Create: `src/lib/transcript-batch.test.ts`
- Modify: `src/lib/bulk-process.ts`
- Modify: `src/lib/bulk-queue-run.ts`
- Modify: `src/components/bulk-settings.tsx`

**Interfaces:**
- Consumes: `fetchTranscript` server function.
- Produces: `buildTranscriptZipEntries(title, videoId, cues, formats)` and `processTranscriptBulkItem(...)`.
- Produces: caption-only items are eligible in the bulk worker and complete as ZIP entries/files rather than being skipped.

- [x] **Step 1: Write failing tests**

Test ZIP entry naming for duplicate/unsafe titles; all four transcript formats plus `manifest.json`; empty cues produce a clear failure; language/vss selection is preserved.

- [x] **Step 2: Run red**
Expected: FAIL because module does not exist.

- [x] **Step 3: Implement ZIP transcript pipeline**

Use `fflate` to zip `.txt`, `.srt`, `.vtt`, `.json`, and manifest metadata per video. Batch behavior: if exactly one transcript item is selected, save its ZIP directly; if multiple transcript items are present, collect each video ZIP into an outer batch ZIP only when memory-safe, otherwise save per-video ZIPs sequentially. Never leave transcript items silently unprocessed.

- [x] **Step 4: Run green**
Run: `npm test`.
Expected: PASS.

- [x] **Step 5: Commit**

`git add src/lib/transcript-batch.ts src/lib/transcript-batch.test.ts src/lib/bulk-process.ts src/lib/bulk-queue-run.ts src/components/bulk-settings.tsx && git commit -m "feat: download batch transcripts as zip"`

### Task 5: Package full extension and PWA share target

**Files:**
- Modify: `scripts/package-velo-extension.mjs`
- Modify: `scripts/repo-invariants.test.mjs`
- Modify: `scripts/grok-pwa-shared.mjs`
- Modify: `scripts/grok-pwa-plugin.test.mjs`
- Modify: `src/components/session-guide.tsx` or `src/components/tools-panel.tsx`

**Interfaces:**
- Produces: `/extensions/velo-full.zip` generated from `extension/`, preserving `/extensions/velo-session.zip`.
- Produces: manifest JSON includes a standards-compliant GET `share_target` whose action is `/` and whose shared URL/text reaches existing `?url=` ingestion.

- [x] **Step 1: Write failing tests**

Extend invariant tests: full zip exists, contains `manifest.json` and `content.js`, and zip bytes match source files. Manifest test parses `share_target` and verifies action/params.

- [x] **Step 2: Run red**
Expected: FAIL because only the session extension exists and no share target is rendered.

- [x] **Step 3: Implement packaging and manifest**

Generalize the packaging helper without breaking the existing session zip test. Add `share_target` to `renderWebManifest`. Add a visible download link for the full extension near the existing capture/session guidance.

- [x] **Step 4: Run green**
Run: `npm test`.
Expected: PASS.

- [x] **Step 5: Commit**

`git add scripts/package-velo-extension.mjs scripts/repo-invariants.test.mjs scripts/grok-pwa-shared.mjs scripts/grok-pwa-plugin.test.mjs src/components/session-guide.tsx src/components/tools-panel.tsx && git commit -m "feat: ship extension package and share target"`

### Task 6: Authenticated metadata plumbing

**Files:**
- Modify: `src/lib/resolve-video.ts`
- Modify: `src/lib/youtube.server.ts`
- Modify: `src/lib/youtube-captions.server.ts`
- Modify: `src/lib/youtube-stream.server.ts`
- Create/modify tests around session cache isolation and schema validation
- Modify client callers in `src/lib/home-actions.ts`, `src/components/transcript-studio.tsx`, `src/components/bulk-downloader.tsx`, `src/lib/bulk-load.ts`

**Interfaces:**
- Produces: server function inputs accept optional `cookies: string` bounded like download endpoints.
- Produces: YouTube server functions accept `session?: MetadataSessionOptions` and authenticated clients never enter global anonymous caches.

- [x] Write schema/cache-isolation tests first; run red; implement plumbing; run green; commit `feat: use sessions for authenticated metadata`.

### Task 7: Watch Later/Liked and playlist/channel scale

**Files:**
- Modify: `src/lib/youtube-parse.ts`, `src/lib/youtube.server.ts`, `src/lib/resolve-video.ts`
- Modify: `src/components/result-list.tsx`, `src/components/bulk-*` as needed
- Create: playlist pagination/selection tests

**Interfaces:**
- Produces: authenticated Watch Later/Liked playlist resolution; continuation-aware playlist/channel loader with explicit `limit` and accurate `total`/`truncated` state.

- [x] Write parser/pagination tests first; run red; implement; run green; commit `feat: expand authenticated feeds and full playlists`.

### Task 8: Durable queue, archive, and output naming

**Files:**
- Create: `src/lib/download-archive.ts`, tests
- Create: `src/lib/bulk-persistence.ts`, tests
- Create/modify output-template module and tests
- Modify bulk components/process/history recording

**Interfaces:**
- Produces: local per-owner archive key `videoId:presetId`, duplicate skip/redownload semantics, serialized queue restore with active items reset to ready, filename token rendering.

- [x] Write archive/persistence/template tests first; run red; implement; run green; commit `feat: make bulk downloads durable and organized`.

### Task 9: Archival postprocessing

**Files:**
- Modify yt-dlp argv/download/server API and download options UI
- Create postprocess option/argv tests
- Add ZIP output support for split chapters if implemented

**Interfaces:**
- Produces: explicit options for embed metadata/chapters/thumbnails/subtitles, SponsorBlock removal, and split chapters; cache keys include every postprocess variant.

- [x] Write argv/cache-key tests first; run red; implement; run green; commit `feat: add archival postprocessing options`.

### Task 10: Audio track selection and honest AI scope

**Files:**
- Modify format/preset types, ytdlp mapping/selectors, download selectors, preset/audio UI
- Modify AI copy in mode tabs/transcript sidebar/command palette

**Interfaces:**
- Produces: exact yt-dlp audio format id preservation and user-selectable original/dub/auto-dub/descriptive tracks.
- Produces: copy no longer claims built-in AI transcription/summarization unless a separately approved implementation exists.

- [x] Write format-id/selector/copy tests first; run red; implement; run green; commit `feat: select audio tracks and clarify AI tooling`.

### Final task: whole-branch verification and review

- [x] Run `npm test && npm run typecheck && npm run lint && npm run build`.
- [x] Inspect `git diff` for unrelated changes and secrets.
- [x] Commit any remaining scoped fixes separately.
- [x] Report exactly which phases are complete and which were deferred, with verification evidence.
