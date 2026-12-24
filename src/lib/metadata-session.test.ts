import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  METADATA_COOKIES_MAX,
  metadataCookiesSchema,
  metadataSessionFromCookies,
} from "./metadata-session.ts";
import { sharedMetadataCacheKey } from "./metadata-cache-policy.ts";

const RAW_SESSION =
  "SID=sidtoken; SAPISID=saptoken; VISITOR_INFO1_LIVE=visitorA; LOGIN_INFO=login";

test("metadata cookie input is optional and bounded like download endpoints", () => {
  assert.equal(metadataCookiesSchema.safeParse(undefined).success, true);
  assert.equal(metadataCookiesSchema.safeParse(RAW_SESSION).success, true);
  assert.equal(metadataCookiesSchema.safeParse("x".repeat(METADATA_COOKIES_MAX)).success, true);
  assert.equal(metadataCookiesSchema.safeParse("x".repeat(METADATA_COOKIES_MAX + 1)).success, false);
  assert.equal(metadataCookiesSchema.safeParse(42).success, false);
});

test("metadata session conversion keeps blank input anonymous and preserves visitor identity", () => {
  assert.equal(metadataSessionFromCookies(undefined), undefined);
  assert.equal(metadataSessionFromCookies("   "), undefined);
  assert.deepEqual(metadataSessionFromCookies(RAW_SESSION), {
    cookie: RAW_SESSION,
    visitorData: "visitorA",
  });
});

test("authenticated metadata never receives a shared anonymous cache key", () => {
  const anonymous = sharedMetadataCacheKey(["playable", "jNQXAC9IVRw"], undefined);
  assert.equal(anonymous, "playable:jNQXAC9IVRw");
  const session = metadataSessionFromCookies(RAW_SESSION);
  assert.equal(sharedMetadataCacheKey(["playable", "jNQXAC9IVRw"], session), null);
  assert.equal(sharedMetadataCacheKey(["captions", "jNQXAC9IVRw", ".en"], session), null);
});

test("anonymous metadata cache keys remain exact and collision-resistant", () => {
  assert.equal(
    sharedMetadataCacheKey(["captions", "jNQXAC9IVRw", ".en", "es"], undefined),
    "captions:jNQXAC9IVRw:.en:es",
  );
  assert.notEqual(
    sharedMetadataCacheKey(["playable", "a"], undefined),
    sharedMetadataCacheKey(["captions", "a"], undefined),
  );
});


function source(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("metadata server functions accept bounded cookies and derive an Innertube session", () => {
  const resolve = source("./resolve-video.ts");
  assert.match(resolve, /cookies:\s*metadataCookiesSchema/);
  assert.match(resolve, /metadataSessionFromCookies\(data\.cookies\)/);
});

test("playable metadata cache lookup is keyed by the anonymous-only cache policy", () => {
  const client = source("./youtube-client.server.ts");
  assert.match(client, /sharedMetadataCacheKey\(\["playable", id\], session\)/);
  assert.match(client, /getPlayableInfo\(\s*yt: InnertubeClient,\s*id: string,\s*session\?: MetadataSessionOptions,\s*\)/);
});

test("caption caches and track fetches carry the authenticated session without sharing it", () => {
  const captions = source("./youtube-captions.server.ts");
  assert.match(captions, /streamYoutubeCaptions\([\s\S]*session\?: MetadataSessionOptions/);
  assert.match(captions, /getTranscriptText\([\s\S]*session\?: MetadataSessionOptions/);
  assert.match(captions, /\["captions", videoId, vssId/);
  assert.match(captions, /sharedMetadataCacheKey\(parts, session\)/);
  assert.match(captions, /cookie: session\.cookie/);
});

test("playback stream metadata uses the authenticated client when cookies are present", () => {
  const stream = source("./youtube-stream.server.ts");
  assert.match(stream, /findRawFormat\(id: string, itag: number, session\?: MetadataSessionOptions\)/);
  assert.match(stream, /getPlayableInfo\(yt, id, session\)/);
  const builder = source("./builder.server.ts");
  assert.match(builder, /metadataSessionFromCookies\(opts\.cookies\)/);
});

test("primary client callers attach vault cookies to metadata server calls", () => {
  for (const rel of [
    "./home-actions.ts",
    "./bulk-load.ts",
    "./bulk-process.ts",
    "./transcript-batch.ts",
    "./hybrid-download.ts",
    "../components/transcript-studio.tsx",
    "../components/transcript-viewer.tsx",
  ]) {
    assert.match(source(rel), /with(?:Metadata)?Cookies\(/, `${rel} must attach optional metadata cookies`);
  }
});
