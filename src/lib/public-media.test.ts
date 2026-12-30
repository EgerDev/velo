import { test } from "node:test";
import assert from "node:assert/strict";
import { externalLink, publicPage, splitMediaLinks } from "./public-media.ts";
import { extractYoutubeLinks } from "./bulk-download.ts";

test("existing YouTube inputs and plain queries stay in the original flow", () => {
  for (const input of [
    "jNQXAC9IVRw",
    "@creator",
    "Costa Rica 4K",
    "youtu.be/jNQXAC9IVRw",
    "https://youtube.com/playlist?list=PL123456789",
    "https://www.youtube.com/@creator",
  ])
    assert.equal(externalLink(input), null, input);
});

test("external and unsupported URLs never become search phrases", () => {
  for (const input of [
    "https://example.org/file?token=redacted",
    "blob:https://example.org/123",
    "file:///tmp/a",
    "ftp://example.org/video",
    "http://example.org/",
    "https://youtube.com/unknown",
  ])
    assert.equal(externalLink(input), input);
  assert.equal(externalLink("vimeo.com/123"), "https://vimeo.com/123");
});

test("only stable public page IDs can be written to library", () => {
  assert.equal(publicPage("https://vimeo.com/123")?.key, "vimeo.com/123");
  for (const url of [
    "https://example.org/temp.mp4",
    "https://vimeo.com/123/secret",
    "https://vimeo.com/123?token=abc",
    "https://vimeo.com/123#anything",
    "https://vimeo.com.example.org/123",
  ])
    assert.equal(publicPage(url), undefined);
});

test("mixed imports strip external URLs before extracting YouTube IDs", () => {
  const link = "https://example.org/video?list=PL123456789012&next=youtu.be/aqz-KE-bpKQ";
  const result = splitMediaLinks(
    [link, link, "https://youtu.be/jNQXAC9IVRw", "vimeo.com/123"].join("\n"),
  );
  assert.deepEqual(result.links, [link, "https://vimeo.com/123"]);
  assert.deepEqual(extractYoutubeLinks(result.youtube).videoIds, ["jNQXAC9IVRw"]);
  assert.deepEqual(extractYoutubeLinks(result.youtube).playlistIds, []);
});
