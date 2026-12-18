import assert from "node:assert/strict";
import test from "node:test";
import { selectDownloadedMedia } from "./media-output.server.ts";

test("the yt-dlp output picker chooses the media container, not subtitle or thumbnail sidecars", () => {
  assert.equal(
    selectDownloadedMedia([
      "media.en.vtt",
      "media.webp",
      "media.jpg",
      "media.mkv",
      "media.mp4.part",
    ]),
    "media.mkv",
  );
  assert.equal(selectDownloadedMedia(["media.en.vtt", "cookies.txt"]), undefined);
});
