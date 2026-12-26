// test-isolation: process — cached server imports use fixture clients.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, beforeEach, test } from "node:test";

// Only substitute the network boundaries. Exercise the real track selection,
// parser, fallback, and shared cache across both public entry points.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (["@/lib/youtube-client.server", "@/lib/ipv4-bind.server", "@/lib/ytdlp.server"].includes(specifier)) {
      return { url: import.meta.url, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});
after(() => hooks.deregister());

export function getClient() { return {}; }
export function getPlayableInfo() {
  const track = { language_code: "en", vss_id: ".en", is_translatable: true, base_url: "https://example.test/captions" };
  return { basic_info: { title: "Fixture" }, captions: { caption_tracks: [track] } };
}

const requests: URL[] = [];
const replies: Response[] = [];
let fallback = "";
beforeEach(() => {
  requests.length = 0;
  replies.length = 0;
  fallback = "";
});
export function fetchDirectIpv4(url: string) {
  requests.push(new URL(url));
  const reply = replies.shift();
  assert.ok(reply, "unexpected upstream request");
  return reply;
}
export function fetchSubtitlesViaYtdlp() { return fallback; }

const valid = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHealthy captions\n";

test("invalid downloads never poison Studio, which retries and caches the healthy response", async () => {
  const { streamYoutubeCaptions, getTranscriptText } = await import("./youtube-captions.server.ts");
  for (const [index, invalid] of [
    "<html>Unavailable</html>", "", "WEBVTTfake\n\n" + valid, "WEBVTT\n\nBad --> timing\nHello",
    "WEBVTT\n\n<html>Unavailable</html>", "WEBVTT\n\n00:00:03.000 --> 00:00:01.000\nReversed",
    valid + "\n00:00:04.000 --> 00:00:03.000\nReversed after valid",
    valid + "\n00:70.000 --> 00:80.000\nImpossible seconds",
    valid + "\n01:65:01.000 --> 01:65:02.000\nImpossible minutes",
    valid + "\n00:01.000 --> bad\nMalformed after valid",
    valid + "\n00:02.000 --> 00:02.000\nZero duration",
    valid + "\n00:02.000 -> 00:03.000\nMalformed delimiter",
    valid + "\nidentifier\n00:02.000 -> 00:03.000\nMalformed delimiter",
  ].entries()) {
    const id = "retry" + index;
    const before = requests.length;
    replies.push(new Response(invalid), new Response("\uFEFF" + valid));
    await assert.rejects(streamYoutubeCaptions(id, "en", ".en"), /WebVTT/);
    const transcript = await getTranscriptText(id);
    assert.equal(transcript.cues[0].text, "Healthy captions");
    assert.equal(await (await streamYoutubeCaptions(id, "en", ".en")).text(), valid);
    assert.equal(requests.length - before, 2);
  }
});

test("empty WebVTT tracks with metadata and comments are distinct from empty responses", async () => {
  const { streamYoutubeCaptions, getTranscriptText } = await import("./youtube-captions.server.ts");
  const empty = "WEBVTT\r\nKind: captions\r\nLanguage: en\r\n\r\nNOTE no speech\r\n";
  replies.push(new Response(empty));
  assert.equal((await streamYoutubeCaptions("silent", "en", ".en")).status, 200);
  assert.deepEqual((await getTranscriptText("silent")).cues, []);
});

test("translated tracks validate direct and fallback responses independently of originals", async () => {
  const { getTranscriptText } = await import("./youtube-captions.server.ts");
  const translated = () => getTranscriptText("translations", "en", ".en", "es");
  const throttled = () => new Response(null, { status: 429 });
  replies.push(new Response(valid), new Response(""), throttled(), throttled());
  assert.equal((await getTranscriptText("translations")).vtt, valid);
  await assert.rejects(translated(), /WebVTT/);
  fallback = "<html>Unavailable</html>";
  await assert.rejects(translated(), /WebVTT/);
  fallback = "\uFEFF" + valid.replace("Healthy captions", "Hola");
  assert.equal((await translated()).cues[0].text, "Hola");
  assert.equal(requests.at(-1)?.searchParams.get("tlang"), "es");
  assert.equal((await translated()).translatedTo?.code, "es");
  assert.equal((await getTranscriptText("translations")).vtt, valid);
});

test("private tracks neither read nor overwrite the public cache", async () => {
  const { getTranscriptText } = await import("./youtube-captions.server.ts");
  const session = { cookie: "fixture=private", visitorData: undefined };
  replies.push(new Response(valid), new Response(valid.replace("Healthy captions", "Private")));
  assert.equal((await getTranscriptText("private")).vtt, valid);
  assert.equal((await getTranscriptText("private", "en", ".en", undefined, session)).cues[0].text, "Private");
  assert.equal((await getTranscriptText("private")).vtt, valid);
});

test("overlapping VTT cues with identifiers, settings and long hour fields retain their timing", async () => {
  const { getTranscriptText } = await import("./youtube-captions.server.ts");
  const vtt = "WEBVTT\n\nid\n100:00:00.000 --> 100:00:02.000 align:start position:0%\nOne\n\n100:00:01.000 --> 100:00:03.000\nTwo";
  replies.push(new Response(vtt));
  const result = await getTranscriptText("overlap");
  assert.deepEqual(result.cues.map((cue) => cue.start), [360000, 360001]);
});

test("only an unspecified track may fall back to the default", async () => {
  const { getTranscriptText } = await import("./youtube-captions.server.ts");
  replies.push(new Response(valid));
  for (const [lang, id] of [["fr", ".fr"], ["fr", ".en"], ["en", ".fr"], ["fr"], [undefined, ".fr"]]) {
    await assert.rejects(getTranscriptText("explicit", lang, id), /caption track/i);
  }
  assert.equal(requests.length, 0);
  assert.equal((await getTranscriptText("explicit")).languageCode, "en");
  assert.equal((await getTranscriptText("explicit", "en")).vssId, ".en");
  assert.equal((await getTranscriptText("explicit", undefined, ".en")).languageCode, "en");
});
