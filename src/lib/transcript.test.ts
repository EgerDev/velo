import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cleanSubtitleText,
  cuesToJson,
  cuesToPlainText,
  cuesToSrt,
  cuesToTimestampedText,
  cuesToVtt,
  formatSrtTime,
  formatTime,
  parseTimeToSeconds,
  parseWebVttIntoCues,
  AI_PROMPT_TEMPLATES,
} from "./transcript.ts";

describe("transcript time formatters", () => {
  it("formats seconds into mm:ss and hh:mm:ss", () => {
    assert.equal(formatTime(0), "00:00");
    assert.equal(formatTime(75), "01:15");
    assert.equal(formatTime(3665), "1:01:05");
  });

  it("formats seconds into SRT timestamp format", () => {
    assert.equal(formatSrtTime(0), "00:00:00,000");
    assert.equal(formatSrtTime(75.42), "00:01:15,420");
    assert.equal(formatSrtTime(3665.8), "01:01:05,800");
  });

  it("parses time strings back to seconds", () => {
    assert.equal(parseTimeToSeconds("01:15.500"), 75.5);
    assert.equal(parseTimeToSeconds("01:01:05,800"), 3665.8);
  });
});

describe("cleanSubtitleText", () => {
  it("strips HTML tags and unescapes entities", () => {
    assert.equal(cleanSubtitleText("<b>Hello</b> &amp; <i>welcome</i>!"), "Hello & welcome!");
    assert.equal(cleanSubtitleText("write &amp;lt;b&amp;gt; for bold"), "write &lt;b&gt; for bold");
    assert.equal(cleanSubtitleText("<scr<b>ipt>x"), "ipt>x");
    assert.equal(cleanSubtitleText("&quot;Quote&#39;s&quot; &lt;tag&gt;"), '"Quote\'s" <tag>');
  });
});

describe("parseWebVttIntoCues", () => {
  it("parses WebVTT content into structured cues", () => {
    const vtt = `WEBVTT
Kind: captions
Language: en

00:00:01.360 --> 00:00:03.040
[Music playing]

00:00:18.640 --> 00:00:21.880
We're no strangers to love

00:00:22.640 --> 00:00:26.960
You know the rules and so do I
`;

    const cues = parseWebVttIntoCues(vtt);
    assert.equal(cues.length, 3);
    assert.equal(cues[0].startFormatted, "00:01");
    assert.equal(cues[0].text, "[Music playing]");
    assert.equal(cues[1].startFormatted, "00:18");
    assert.equal(cues[1].text, "We're no strangers to love");
    assert.equal(cues[2].text, "You know the rules and so do I");
  });
});

describe("transcript export formats", () => {
  const cues = [
    {
      id: 1,
      start: 0,
      end: 3.5,
      startFormatted: "00:00",
      endFormatted: "00:03",
      text: "Introduction to AI.",
    },
    {
      id: 2,
      start: 3.5,
      end: 7.0,
      startFormatted: "00:03",
      endFormatted: "00:07",
      text: "Building neural networks.",
    },
  ];

  it("converts cues to plain text", () => {
    assert.equal(cuesToPlainText(cues), "Introduction to AI. Building neural networks.");
  });

  it("converts cues to timestamped text", () => {
    const text = cuesToTimestampedText(cues);
    assert.match(text, /\[00:00\] Introduction to AI\./);
    assert.match(text, /\[00:03\] Building neural networks\./);
  });

  it("converts cues to valid SRT format", () => {
    const srt = cuesToSrt(cues);
    assert.match(srt, /1\n00:00:00,000 --> 00:00:03,500\nIntroduction to AI\./);
    assert.match(srt, /2\n00:00:03,500 --> 00:00:07,000\nBuilding neural networks\./);
  });

  it("converts cues to valid WebVTT format", () => {
    const vtt = cuesToVtt(cues);
    assert.match(vtt, /^WEBVTT/);
    assert.match(vtt, /00:00:00\.000 --> 00:00:03\.500\nIntroduction to AI\./);
  });

  it("neutralizes '-->' inside cue payload text so exports stay parseable", () => {
    const arrowCues = [
      {
        id: 1,
        start: 0,
        end: 2.5,
        startFormatted: "00:00",
        endFormatted: "00:02",
        text: "map A --> B",
      },
    ];

    const vtt = cuesToVtt(arrowCues);
    const srt = cuesToSrt(arrowCues);

    // Timing lines still use the real " --> " delimiter.
    const timingLine = /^\d{2}:\d{2}:\d{2}[.,]\d{3} --> \d{2}:\d{2}:\d{2}[.,]\d{3}$/;
    assert.match(vtt, /00:00:00\.000 --> 00:00:02\.500/);
    assert.match(srt, /00:00:00,000 --> 00:00:02,500/);

    // No payload (non-timing) line may contain "-->", or strict WebVTT/SRT
    // parsers treat it as a malformed timing line and drop the cue.
    for (const output of [vtt, srt]) {
      for (const line of output.split("\n")) {
        if (timingLine.test(line)) continue;
        assert.ok(
          !line.includes("-->"),
          `payload line still contains "-->": ${JSON.stringify(line)}`,
        );
      }
    }

    // The delimiter is replaced with the visually equivalent Unicode arrow.
    assert.match(vtt, /map A → B/);
    assert.match(srt, /map A → B/);
  });

  it("escapes '&' and '<' in WebVTT cue text but leaves SRT alone", () => {
    // YouTube ships `&lt;` and cleanSubtitleText decodes it, so a code caption
    // like `x < y` would be written raw and a WebVTT parser eats everything up
    // to the next `>`.
    const markupCues = [
      {
        id: 1,
        start: 0,
        end: 2,
        startFormatted: "00:00",
        endFormatted: "00:02",
        text: "if x < y && y > z",
      },
    ];
    const vtt = cuesToVtt(markupCues);
    assert.match(vtt, /\nif x &lt; y &amp;&amp; y > z$/);
    // Our own reader gets the original text back.
    assert.equal(parseWebVttIntoCues(vtt)[0]?.text, "if x < y && y > z");
    // SRT has no entity decoding; escaping there would show `&amp;` on screen.
    assert.match(cuesToSrt(markupCues), /\nif x < y && y > z\n/);
  });

  it("converts cues to valid JSON", () => {
    const jsonStr = cuesToJson(cues);
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].text, "Introduction to AI.");
  });
});

describe("AI prompt templates", () => {
  it("includes executive summary, study notes, Q&A, and chapters templates", () => {
    const ids = AI_PROMPT_TEMPLATES.map((t) => t.id);
    assert.ok(ids.includes("summary"));
    assert.ok(ids.includes("notes"));
    assert.ok(ids.includes("qa"));
    assert.ok(ids.includes("chapters"));
    assert.ok(ids.includes("action_items"));
    assert.ok(ids.includes("social_thread"));

    const summaryTmpl = AI_PROMPT_TEMPLATES.find((t) => t.id === "summary");
    const formatted = summaryTmpl?.prompt("Test Video", "Sample transcript body");
    assert.match(formatted ?? "", /Test Video/);
    assert.match(formatted ?? "", /Sample transcript body/);
  });
});

it("a literal entity in a caption survives a VTT export and import", () => {
  const text = "write &lt;b&gt; & x < y";
  const cue = { id: 1, start: 1, end: 2, startFormatted: "0:01", endFormatted: "0:02", text };
  assert.equal(parseWebVttIntoCues(cuesToVtt([cue]))[0]?.text, text);
});
