/** Downsample mono/channel PCM samples into normalized [0.05..1] peak amplitudes for waveform rendering. */
export function extractWaveformPeaks(samples: Float32Array, barCount: number): number[] {
  const count = Math.max(8, Math.min(240, Math.floor(barCount)));
  if (samples.length === 0) return Array.from({ length: count }, () => 0.1);
  const blockSize = Math.max(1, Math.floor(samples.length / count));
  const raw: number[] = [];
  let maxPeak = 0;

  for (let i = 0; i < count; i++) {
    const start = i * blockSize;
    const end = Math.min(samples.length, start + blockSize);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += stride) {
      const v = Math.abs(samples[j]);
      if (v > peak) peak = v;
    }
    raw.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }

  const norm = maxPeak > 0.0001 ? maxPeak : 1;
  return raw.map((v) => Math.max(0.06, Math.min(1, v / norm)));
}

/** Deterministic placeholder envelope shown before a local cached audio blob is decoded. */
export function synthesizePreviewPeaks(seed: string, barCount = 72): number[] {
  const count = Math.max(8, Math.min(240, Math.floor(barCount)));
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < count; i++) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const rand = ((hash >>> 0) % 1000) / 1000;
    const edgeFade = Math.sin(((i + 0.5) / count) * Math.PI);
    const val = 0.15 + (0.25 + 0.6 * rand) * (0.45 + 0.55 * edgeFade);
    bars.push(Math.max(0.08, Math.min(0.98, Math.round(val * 100) / 100)));
  }
  return bars;
}

/** Decode an audio Blob in the browser via Web Audio API and return normalized waveform peaks. */
export async function decodeBlobWaveformPeaks(blob: Blob, barCount = 80): Promise<number[] | null> {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  const ctx = new AudioCtx();
  try {
    const arr = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arr.slice(0));
    const channelData = audioBuffer.getChannelData(0);
    return extractWaveformPeaks(channelData, barCount);
  } catch {
    return null;
  } finally {
    void ctx.close().catch(() => {});
  }
}
