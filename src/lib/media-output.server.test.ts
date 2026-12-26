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

test("the selection sidecar records only delivered numeric metadata", async () => {
  const { selectedFormat } = await import("./media-output.server.ts");
  assert.deepEqual(selectedFormat("299+140-12|1080|59.94\n"), {
    itag: 299, audioItag: 140, height: 1080, fps: 59.94,
  });
  assert.equal(selectedFormat("251-4|NA|NA").itag, 251);
  assert.equal(selectedFormat("96|1080|30").audioItag, undefined);
  assert.throws(() => selectedFormat("NA|NA|NA"), /identify/);
});
