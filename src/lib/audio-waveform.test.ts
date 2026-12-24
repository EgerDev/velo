import assert from "node:assert/strict";
import { test } from "node:test";
import { extractWaveformPeaks, synthesizePreviewPeaks } from "./audio-waveform.ts";

test("extractWaveformPeaks downsamples and normalizes audio samples", () => {
  const samples = new Float32Array(160);
  for (let i = 0; i < 80; i++) samples[i] = 0.25;
  for (let i = 80; i < 160; i++) samples[i] = -0.5;
  const peaks = extractWaveformPeaks(samples, 16);
  assert.equal(peaks.length, 16);
  assert.equal(peaks[0], 0.5);
  assert.equal(peaks[15], 1);
});

test("synthesizePreviewPeaks returns deterministic bounded bars", () => {
  const a = synthesizePreviewPeaks("jNQXAC9IVRw", 48);
  const b = synthesizePreviewPeaks("jNQXAC9IVRw", 48);
  assert.deepEqual(a, b);
  assert.equal(a.length, 48);
  assert.ok(a.every((v) => v >= 0.08 && v <= 0.98));
});
