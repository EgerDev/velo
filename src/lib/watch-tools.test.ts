import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildUnifiedTimeline,
  computeChannelCadence,
  exportTimelineJsonFeed,
  exportTimelineMarkdown,
  exportWatchOpml,
  normalizeChannelTags,
  parseNewPipeOrFreeTubeSubscriptions,
  parseTakeoutSubscriptionsCsv,
  parseWatchOpml,
} from "./watch-tools.ts";
import type { WatchedChannel } from "./watch-store.ts";
import type { FeedVideo } from "./watch-feed.ts";

const CHANNELS: WatchedChannel[] = [
  { channelId: "UC_x5XG1OV2P6uZZ5FSM9Ttw", title: "Google Developers", lastSeenMs: 1000, addedAt: 1, tags: ["tech"] },
  { channelId: "UCYO_jab_esuFRV4b17AJtAw", title: "3Blue1Brown", lastSeenMs: 5000, addedAt: 1, tags: ["math"] },
];

const FEEDS: Record<string, FeedVideo[]> = {
  UC_x5XG1OV2P6uZZ5FSM9Ttw: [
    { id: "aaaaaaaaaaa", title: "Keynote", publishedAt: "", publishedMs: 3000, author: "Google", description: "", views: 100, thumbnail: "" },
  ],
  UCYO_jab_esuFRV4b17AJtAw: [
    { id: "bbbbbbbbbbb", title: "Linear Algebra", publishedAt: "", publishedMs: 4000, author: "3B1B", description: "", views: 200, thumbnail: "" },
    { id: "ccccccccccc", title: "Neural Nets", publishedAt: "", publishedMs: 6000, author: "3B1B", description: "", views: 300, thumbnail: "" },
  ],
};

test("buildUnifiedTimeline sorts newest first and filters by tag, query, and onlyNew", () => {
  const all = buildUnifiedTimeline(CHANNELS, FEEDS);
  assert.deepEqual(all.map((v) => v.id), ["ccccccccccc", "bbbbbbbbbbb", "aaaaaaaaaaa"]);

  const freshOnly = buildUnifiedTimeline(CHANNELS, FEEDS, { onlyNew: true });
  assert.deepEqual(freshOnly.map((v) => v.id), ["ccccccccccc", "aaaaaaaaaaa"]);

  const techOnly = buildUnifiedTimeline(CHANNELS, FEEDS, { tag: "tech" });
  assert.deepEqual(techOnly.map((v) => v.id), ["aaaaaaaaaaa"]);
});

test("exportWatchOpml and parseWatchOpml round-trip channels, category tags, and per-tag filtering", () => {
  const xml = exportWatchOpml(CHANNELS);
  assert.ok(xml.includes('version="2.0"'));
  const parsed = parseWatchOpml(xml);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].channelId, "UC_x5XG1OV2P6uZZ5FSM9Ttw");
  assert.deepEqual(parsed[0].tags, ["tech"]);

  const mathOnly = exportWatchOpml(CHANNELS, { tag: "math" });
  const parsedMath = parseWatchOpml(mathOnly);
  assert.equal(parsedMath.length, 1);
  assert.equal(parsedMath[0].channelId, "UCYO_jab_esuFRV4b17AJtAw");
});

test("parseTakeoutSubscriptionsCsv parses Google Takeout CSV with quoted titles", () => {
  const csv = [
    "Channel Id,Channel Url,Channel Title",
    'UC_x5XG1OV2P6uZZ5FSM9Ttw,http://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw,"Google, Developers"',
    "UCYO_jab_esuFRV4b17AJtAw,http://www.youtube.com/channel/UCYO_jab_esuFRV4b17AJtAw,3Blue1Brown",
  ].join("\n");
  const imported = parseTakeoutSubscriptionsCsv(csv);
  assert.equal(imported.length, 2);
  assert.equal(imported[0].title, "Google, Developers");
  assert.equal(imported[1].title, "3Blue1Brown");
});

test("normalizeChannelTags strips hashes and deduplicates", () => {
  assert.deepEqual(normalizeChannelTags("#tech, math, tech"), ["tech", "math"]);
});

test("keyword alerts, mute/dismiss, cadence stats, NewPipe/FreeTube import, and Markdown/JSON Feed exports work", () => {
  const mutedChannels: WatchedChannel[] = [
    { ...CHANNELS[0], muted: true },
    CHANNELS[1],
  ];
  const entries = buildUnifiedTimeline(mutedChannels, FEEDS, {
    keywordAlerts: ["neural"],
    dismissedVideoIds: new Set(["bbbbbbbbbbb"]),
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, "ccccccccccc");
  assert.deepEqual(entries[0].matchedAlerts, ["neural"]);

  const cadence = computeChannelCadence([
    { id: "1", title: "A", publishedAt: "", publishedMs: 14 * 86_400_000, author: "", description: "", views: null, thumbnail: "" },
    { id: "2", title: "B", publishedAt: "", publishedMs: 7 * 86_400_000, author: "", description: "", views: null, thumbnail: "" },
    { id: "3", title: "C", publishedAt: "", publishedMs: 0, author: "", description: "", views: null, thumbnail: "" },
  ]);
  assert.ok(cadence && cadence.uploadsPerWeek >= 0.9);

  const np = parseNewPipeOrFreeTubeSubscriptions(
    JSON.stringify({
      subscriptions: [{ url: "https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw", name: "Google Dev" }],
    }),
  );
  assert.equal(np.length, 1);
  assert.equal(np[0].title, "Google Dev");

  const ft = parseNewPipeOrFreeTubeSubscriptions(
    '{"name":"All","subscriptions":[{"id":"UCYO_jab_esuFRV4b17AJtAw","name":"3B1B"}]}\n',
  );
  assert.equal(ft.length, 1);
  assert.equal(ft[0].channelId, "UCYO_jab_esuFRV4b17AJtAw");

  const md = exportTimelineMarkdown(entries);
  assert.ok(md.includes("**3Blue1Brown**"));
  assert.ok(md.includes("**[NEW]**"));

  const jf = JSON.parse(exportTimelineJsonFeed(entries));
  assert.equal(jf.version, "https://jsonfeed.org/version/1.1");
  assert.equal(jf.items.length, 1);
});

test("OPML keeps all six tags and JSON Feed supplies content for every upload", () => {
  const tags = normalizeChannelTags("a,b,c,d,e,f,g");
  assert.deepEqual(tags, ["a", "b", "c", "d", "e", "f"]);
  const [channel] = parseWatchOpml(exportWatchOpml([{ ...CHANNELS[0], tags }]));
  assert.deepEqual(channel.tags, tags);
  const entries = buildUnifiedTimeline(CHANNELS, FEEDS);
  entries[0].description = "An introduction to neural nets.";
  const feed = JSON.parse(exportTimelineJsonFeed(entries));
  assert.deepEqual(feed.items.map((v: { content_text: string }) => v.content_text), [
    "An introduction to neural nets.", "Linear Algebra", "Keynote",
  ]);
});

test("channel queues ignore hidden timeline filters and still respect tag and dismissal", () => {
  const channel = CHANNELS[0];
  const feeds = { [channel.channelId]: [
    { ...FEEDS[channel.channelId][0], title: "Trailer #shorts" },
    { ...FEEDS[channel.channelId][0], id: "hidden" },
  ] };
  const opts = { query: "no match", hideShorts: true, tag: "tech", dismissedVideoIds: new Set(["hidden"]) };
  assert.deepEqual(buildUnifiedTimeline(CHANNELS, feeds, opts), []);
  const entries = buildUnifiedTimeline(CHANNELS, feeds, { ...opts, viewMode: "channels" });
  assert.deepEqual(entries.filter((v) => v.isNew).map((v) => v.id), ["aaaaaaaaaaa"]);
});
