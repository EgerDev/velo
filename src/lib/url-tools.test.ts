import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildVeloDeepLink,
  buildYoutubeEmbedHtml,
  canonicalizeYoutubeUrl,
  formatVideoCitation,
  parseTimestampParam,
  parseUrlTimestamp,
} from "./url-tools.ts";

test("parseTimestampParam handles raw seconds and h/m/s notation", () => {
  assert.equal(parseTimestampParam("90"), 90);
  assert.equal(parseTimestampParam("90s"), 90);
  assert.equal(parseTimestampParam("1m30s"), 90);
  assert.equal(parseTimestampParam("1h2m3s"), 3723);
  assert.equal(parseTimestampParam("0"), 0);
  assert.equal(parseTimestampParam(""), null);
  assert.equal(parseTimestampParam("abc"), null);
});

test("parseUrlTimestamp extracts start time from watch, short, embed, and hash URLs", () => {
  assert.equal(parseUrlTimestamp("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=43s&si=track123"), 43);
  assert.equal(parseUrlTimestamp("https://youtu.be/dQw4w9WgXcQ?t=2m15s"), 135);
  assert.equal(parseUrlTimestamp("https://www.youtube.com/embed/dQw4w9WgXcQ?start=120"), 120);
  assert.equal(parseUrlTimestamp("https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=1m5s"), 65);
  assert.equal(parseUrlTimestamp("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(parseUrlTimestamp("dQw4w9WgXcQ"), null);
});

test("canonicalizeYoutubeUrl strips tracking parameters and optionally formats short/timestamp links", () => {
  assert.equal(
    canonicalizeYoutubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abcdef&pp=ygUEdGVzdA%3D%3D&ab_channel=Rick&t=90s"),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90",
  );
  assert.equal(
    canonicalizeYoutubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abcdef&t=90s", { timestampSec: false }),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  );
  assert.equal(
    canonicalizeYoutubeUrl("dQw4w9WgXcQ", { short: true, timestampSec: 42 }),
    "https://youtu.be/dQw4w9WgXcQ?t=42",
  );
  assert.equal(
    canonicalizeYoutubeUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890abcdef&si=zzz", { keepPlaylist: true }),
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890abcdef",
  );
  assert.equal(
    canonicalizeYoutubeUrl("https://www.youtube.com/playlist?list=PL1234567890abcdef&si=zzz"),
    "https://www.youtube.com/playlist?list=PL1234567890abcdef",
  );
});

test("buildVeloDeepLink builds clean shareable URLs", () => {
  const link = buildVeloDeepLink({
    origin: "https://velo.example/",
    videoId: "dQw4w9WgXcQ",
    preset: "fullhd",
    timestampSec: 75,
  });
  const parsed = new URL(link);
  assert.equal(parsed.origin, "https://velo.example");
  assert.equal(parsed.searchParams.get("url"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=75");
  assert.equal(parsed.searchParams.get("preset"), "fullhd");
});

test("formatVideoCitation produces markdown, html, plain, and timestamped strings safely", () => {
  const video = {
    id: "dQw4w9WgXcQ",
    title: 'Never Gonna [Give] "You" Up',
    author: "Rick Astley",
    publishedAt: "2009-10-25T00:00:00.000Z",
  };
  assert.equal(
    formatVideoCitation(video, "markdown"),
    '[Never Gonna \\[Give\\] "You" Up](https://www.youtube.com/watch?v=dQw4w9WgXcQ) — Rick Astley (2009)',
  );
  assert.ok(formatVideoCitation(video, "html").includes("&quot;You&quot;"));
  assert.equal(
    formatVideoCitation(video, "timestamped", 95),
    '[1:35] Never Gonna [Give] "You" Up — https://youtu.be/dQw4w9WgXcQ?t=95',
  );
  assert.equal(
    formatVideoCitation(video, "plain"),
    'Never Gonna [Give] "You" Up — Rick Astley (2009) (https://www.youtube.com/watch?v=dQw4w9WgXcQ)',
  );
  assert.equal(
    formatVideoCitation(video, "apa", 95),
    'Rick Astley. (2009). Never Gonna [Give] "You" Up [Video]. YouTube. https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95',
  );
  const bib = formatVideoCitation(video, "bibtex");
  assert.ok(bib.startsWith("@online{rickastley_dQw4w9WgXcQ,"));
  assert.ok(bib.includes("year = {2009}"));
  assert.ok(formatVideoCitation(video, "mla").includes("uploaded by Rick Astley, 2009"));
  assert.ok(formatVideoCitation(video, "chicago").includes("YouTube video, 2009."));
  assert.ok(formatVideoCitation(video, "harvard").includes("Available at: https://www.youtube.com/watch?v=dQw4w9WgXcQ."));
  assert.ok(formatVideoCitation(video, "ieee").includes("[Online]. Available:"));
});

test("buildYoutubeEmbedHtml supports nocookie, responsive wrapper, loop, and start seconds", () => {
  const html = buildYoutubeEmbedHtml({
    videoId: "dQw4w9WgXcQ",
    title: 'Demo "Video"',
    privacyEnhanced: true,
    startSec: 45,
    loop: true,
    responsive: true,
  });
  assert.ok(html.startsWith('<div style="position:relative;width:100%;aspect-ratio:16/9'));
  assert.ok(html.includes("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?"));
  assert.ok(html.includes("start=45"));
  assert.ok(html.includes("loop=1"));
  assert.ok(html.includes("playlist=dQw4w9WgXcQ"));
  assert.ok(html.includes("title=\"Demo &quot;Video&quot;\""));
});
