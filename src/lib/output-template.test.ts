import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_OUTPUT_TEMPLATE,
  effectiveOutputTemplate,
  renderOutputTemplate,
  validateOutputTemplate,
} from "./output-template.ts";

const context = {
  title: "A/B: Test",
  id: "jNQXAC9IVRw",
  author: "Channel Name",
  ext: "mp4",
  preset: "1080p",
  index: 7,
  playlist: "Favorites",
};

test("the default template preserves existing title.ext naming", () => {
  assert.equal(DEFAULT_OUTPUT_TEMPLATE, "{title}.{ext}");
  assert.equal(renderOutputTemplate("", { ...context, index: null }), "AB Test.mp4");
});

test("filename templates render metadata, collection, numbering, and extension tokens", () => {
  assert.equal(
    renderOutputTemplate("{playlist} - {index} - {title} ({author}) [{id}] [{preset}].{ext}", context),
    "Favorites - 07 - AB Test (Channel Name) [jNQXAC9IVRw] [1080p].mp4",
  );
});

test("missing optional collection tokens do not leave dangling separators", () => {
  assert.equal(
    renderOutputTemplate("{index} - {playlist} - {title}.{ext}", { ...context, index: null, playlist: null }),
    "AB Test.mp4",
  );
});

test("an extension is appended when the template omits it", () => {
  assert.equal(renderOutputTemplate("{title}", context), "AB Test.mp4");
});

test("unknown tokens are reported and unsafe rendering falls back to the default", () => {
  assert.equal(validateOutputTemplate("{title}-{unknown}.{ext}"), "Unknown filename token: unknown");
  assert.equal(validateOutputTemplate("{title}.{ext}"), null);
  assert.equal(renderOutputTemplate("{title}-{unknown}.{ext}", context), "AB Test.mp4");
});

test("long rendered names are truncated without losing the extension", () => {
  const rendered = renderOutputTemplate("{title}.{ext}", { ...context, title: "x".repeat(300) });
  assert.ok(rendered.length <= 160);
  assert.ok(rendered.endsWith(".mp4"));
});

test("uppercase or otherwise unknown brace tokens are rejected instead of leaking into filenames", () => {
  assert.equal(validateOutputTemplate("{title}.{EXT}"), "Unknown filename token: EXT");
  assert.equal(renderOutputTemplate("{title}.{EXT}", context), "AB Test.mp4");
});

test("collection downloads use numbered default names unless the user customized the template", () => {
  assert.equal(effectiveOutputTemplate(DEFAULT_OUTPUT_TEMPLATE, 7), "{index} - {title}.{ext}");
  assert.equal(effectiveOutputTemplate(DEFAULT_OUTPUT_TEMPLATE, null), DEFAULT_OUTPUT_TEMPLATE);
  assert.equal(effectiveOutputTemplate("{author} - {title}.{ext}", 7), "{author} - {title}.{ext}");
});

test("date and year tokens render cleanly and validate", () => {
  assert.equal(validateOutputTemplate("{date} - {year} - {month} - {channel_id} - {title}.{ext}"), null);
  assert.equal(
    renderOutputTemplate("{date} - {year} - {month} - {channel_id} - {title}.{ext}", {
      ...context,
      date: "2026-04-15",
      channelId: "UC12345",
    }),
    "2026-04-15 - 2026 - 2026-04 - UC12345 - AB Test.mp4",
  );
});

test("ascii-slug and windows-strict sanitization modes normalize filenames safely", () => {
  assert.equal(
    renderOutputTemplate("{title}.{ext}", {
      ...context,
      index: null,
      title: "Café & Résumé: Part 1!",
      sanitizationMode: "ascii-slug",
    }),
    "Cafe-Resume-Part-1.mp4",
  );
  assert.equal(
    renderOutputTemplate("{title}.{ext}", {
      ...context,
      index: null,
      title: "CON",
      sanitizationMode: "windows-strict",
    }),
    "CON_file.mp4",
  );
});
