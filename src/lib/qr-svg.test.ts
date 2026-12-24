import assert from "node:assert/strict";
import { test } from "node:test";
import { buildQrSvg, encodeQrMatrix } from "./qr-svg.ts";

test("encodeQrMatrix chooses valid QR version and builds standard finder patterns", () => {
  const short = encodeQrMatrix("https://youtu.be/dQw4w9WgXcQ");
  assert.equal(short.version, 2);
  assert.equal(short.size, 25);
  // Top-left finder corners and center dot are always dark
  assert.equal(short.modules[0][0], true);
  assert.equal(short.modules[3][3], true);
  assert.equal(short.modules[1][1], false);
  // Fixed dark module at (size - 8, 8)
  assert.equal(short.modules[short.size - 8][8], true);

  const longer = encodeQrMatrix("https://velo.app/?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ%26t%3D95&preset=fullhd");
  assert.ok(longer.version >= 5 && longer.version <= 10);
  assert.equal(longer.modules.length, longer.size);
});

test("buildQrSvg produces well-formed SVG with quiet zone and rejects oversized payloads", () => {
  const svg = buildQrSvg("https://youtu.be/dQw4w9WgXcQ");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('viewBox="0 0 33 33"'));
  assert.ok(svg.includes("<rect "));
  assert.throws(() => encodeQrMatrix("a".repeat(300)), /too long/i);
});
