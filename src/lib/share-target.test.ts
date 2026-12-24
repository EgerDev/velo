import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deepLinkFromSearchParams } from "./share-target.ts";

describe("deepLinkFromSearchParams", () => {
  it("keeps the existing v/url/q deep-link precedence", () => {
    assert.equal(
      deepLinkFromSearchParams(new URLSearchParams("v=jNQXAC9IVRw&url=https%3A%2F%2Fyoutu.be%2Faqz-KE-bpKQ")),
      "jNQXAC9IVRw",
    );
    assert.equal(
      deepLinkFromSearchParams(new URLSearchParams("url=https%3A%2F%2Fyoutu.be%2Faqz-KE-bpKQ&q=ignored")),
      "https://youtu.be/aqz-KE-bpKQ",
    );
    assert.equal(deepLinkFromSearchParams(new URLSearchParams("q=cats")), "cats");
  });

  it("extracts a YouTube URL shared in the text field", () => {
    const shared = "Check this out https://www.youtube.com/watch?v=jNQXAC9IVRw — wild";
    assert.equal(
      deepLinkFromSearchParams(new URLSearchParams(`text=${encodeURIComponent(shared)}`)),
      "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    );
  });

  it("extracts a playlist URL shared in the text field", () => {
    const shared = "Playlist: https://www.youtube.com/playlist?list=PLrAXtmErZgOdP_8GztsuKi9up55ofpq42";
    assert.equal(
      deepLinkFromSearchParams(new URLSearchParams(`text=${encodeURIComponent(shared)}`)),
      "https://www.youtube.com/playlist?list=PLrAXtmErZgOdP_8GztsuKi9up55ofpq42",
    );
  });

  it("extracts a channel URL shared in the text field", () => {
    const shared = "Channel: https://www.youtube.com/@veritasium/videos";
    assert.equal(
      deepLinkFromSearchParams(new URLSearchParams(`text=${encodeURIComponent(shared)}`)),
      "https://www.youtube.com/@veritasium",
    );
  });

  it("falls back to plain shared text as a search and returns null when empty", () => {
    assert.equal(deepLinkFromSearchParams(new URLSearchParams("text=lofi%20beats")), "lofi beats");
    assert.equal(deepLinkFromSearchParams(new URLSearchParams("title=only%20a%20title")), null);
  });
});

describe("share target home wiring", () => {
  it("the home route consumes shared url/text through deepLinkFromSearchParams", () => {
    const source = readFileSync(new URL("../routes/index.tsx", import.meta.url), "utf8");
    assert.match(source, /deepLinkFromSearchParams\(params\)/);
  });
});
