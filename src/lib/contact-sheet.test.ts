import assert from "node:assert/strict";
import { test } from "node:test";
import { extractDominantColorsFromRgba } from "./contact-sheet.ts";

test("extractDominantColorsFromRgba returns distinct ranked HEX swatches and skips transparent pixels", () => {
  const pixels: number[] = [];
  // 20 amber pixels
  for (let i = 0; i < 20; i += 1) pixels.push(224, 164, 60, 255);
  // 10 deep blue pixels
  for (let i = 0; i < 10; i += 1) pixels.push(20, 48, 120, 255);
  // 5 transparent pixels (ignored)
  for (let i = 0; i < 5; i += 1) pixels.push(0, 255, 0, 0);

  const swatches = extractDominantColorsFromRgba(pixels, 4);
  assert.equal(swatches.length, 2);
  assert.equal(swatches[0].hex, "#E0A43C");
  assert.equal(swatches[0].share, 67);
  assert.equal(swatches[1].hex, "#143078");
  assert.equal(swatches[1].share, 33);
});
