/**
 * Browser Canvas utilities for thumbnail contact sheets, 1:1 square cover crops,
 * and dominant HEX color palette extraction. Pure color math is testable in Node.
 */

export type RgbSwatch = {
  hex: string;
  r: number;
  g: number;
  b: number;
  share: number;
};

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

/**
 * Pure bucket-quantization color palette extractor from RGBA pixel buffers.
 * Skips near-transparent pixels and prefers distinct hues by enforcing a
 * minimum Euclidean distance between returned swatches.
 */
export function extractDominantColorsFromRgba(
  rgba: Uint8ClampedArray | number[],
  maxColors = 5,
): RgbSwatch[] {
  const buckets = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
  let total = 0;

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 128) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const entry = buckets.get(key) ?? { count: 0, rSum: 0, gSum: 0, bSum: 0 };
    entry.count += 1;
    entry.rSum += r;
    entry.gSum += g;
    entry.bSum += b;
    buckets.set(key, entry);
    total += 1;
  }

  if (total === 0) return [];

  const ranked = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => {
      const r = Math.round(entry.rSum / entry.count);
      const g = Math.round(entry.gSum / entry.count);
      const b = Math.round(entry.bSum / entry.count);
      return { r, g, b, hex: rgbToHex(r, g, b), share: Math.round((entry.count / total) * 100) };
    });

  const picked: RgbSwatch[] = [];
  for (const cand of ranked) {
    const distinct = picked.every((p) => {
      const dist = Math.hypot(cand.r - p.r, cand.g - p.g, cand.b - p.b);
      return dist >= 42;
    });
    if (distinct) picked.push(cand);
    if (picked.length >= maxColors) break;
  }
  return picked;
}

async function loadImageViaRelay(url: string): Promise<HTMLImageElement> {
  const relayUrl = `/api/relay?url=${encodeURIComponent(url)}`;
  const res = await fetch(relayUrl);
  if (!res.ok) throw new Error(`Image fetch failed (${res.status})`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode image"));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Extract dominant HEX palette from a YouTube thumbnail URL via the relay. */
export async function extractPaletteFromUrl(imageUrl: string, count = 5): Promise<RgbSwatch[]> {
  const img = await loadImageViaRelay(imageUrl);
  const w = 64;
  const h = 36;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  return extractDominantColorsFromRgba(data, count);
}

/** Center-crop any image URL into a 1:1 square PNG Blob (default 1080×1080 for cover art). */
export async function cropSquareCoverBlob(imageUrl: string, size = 1080): Promise<Blob> {
  const img = await loadImageViaRelay(imageUrl);
  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const sx = Math.floor(((img.naturalWidth || img.width) - side) / 2);
  const sy = Math.floor(((img.naturalHeight || img.height) - side) / 2);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to encode square cover PNG.");
  return blob;
}

/** Render a downloadable PNG contact sheet combining cover + storyboard keyframes + metadata. */
export async function generateContactSheetBlob(opts: {
  title: string;
  author: string;
  videoId: string;
  durationLabel: string;
  coverUrl: string;
  frameUrls: Array<{ label: string; url: string }>;
  theme?: "dark" | "light";
  layout?: "hero" | "grid-2x2";
  showLabels?: boolean;
}): Promise<Blob> {
  const isLight = opts.theme === "light";
  const layout = opts.layout ?? "hero";
  const showLabels = opts.showLabels !== false;
  const width = 1280;
  const height = layout === "grid-2x2" ? 860 : 880;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  const bg = isLight ? "#f7f6f3" : "#0e0e11";
  const cardBg = isLight ? "#eceae4" : "#16161a";
  const tileBg = isLight ? "#e4e1d9" : "#18181c";
  const fg = isLight ? "#18181b" : "#f4f4f5";
  const muted = isLight ? "#52525b" : "#a1a1aa";
  const accent = isLight ? "#b45309" : "#e0a43c";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = accent;
  ctx.font = "600 14px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(`VELO CONTACT SHEET  ·  ID ${opts.videoId}  ·  ${opts.durationLabel}`, 40, 44);

  ctx.fillStyle = fg;
  ctx.font = "600 28px system-ui, -apple-system, sans-serif";
  const clippedTitle = opts.title.length > 68 ? `${opts.title.slice(0, 67)}…` : opts.title;
  ctx.fillText(clippedTitle, 40, 82);

  ctx.fillStyle = muted;
  ctx.font = "400 16px system-ui, -apple-system, sans-serif";
  ctx.fillText(opts.author, 40, 108);

  const loaded = await Promise.allSettled([
    loadImageViaRelay(opts.coverUrl),
    ...opts.frameUrls.slice(0, 3).map((f) => loadImageViaRelay(f.url)),
  ]);

  if (layout === "grid-2x2") {
    const tiles = [
      { label: "Cover", res: loaded[0] },
      ...opts.frameUrls.slice(0, 3).map((f, idx) => ({ label: f.label, res: loaded[idx + 1] })),
    ];
    const cellW = 590;
    const cellH = 332;
    const gap = 20;
    tiles.slice(0, 4).forEach((tile, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const tx = 40 + col * (cellW + gap);
      const ty = 132 + row * (cellH + gap);
      ctx.fillStyle = tileBg;
      ctx.fillRect(tx, ty, cellW, cellH);
      if (tile.res?.status === "fulfilled") {
        ctx.drawImage(tile.res.value, tx, ty, cellW, cellH);
      }
      if (showLabels) {
        ctx.fillStyle = "rgba(0,0,0,0.72)";
        ctx.fillRect(tx + 10, ty + cellH - 32, 136, 24);
        ctx.fillStyle = "#f4f4f5";
        ctx.font = "600 12px ui-monospace, Menlo, monospace";
        ctx.fillText(tile.label, tx + 18, ty + cellH - 15);
      }
    });
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Failed to encode contact sheet PNG.");
    return blob;
  }

  // Main hero thumbnail (16:9 centered top)
  const heroX = 40;
  const heroY = 132;
  const heroW = 820;
  const heroH = 461;
  ctx.fillStyle = tileBg;
  ctx.fillRect(heroX, heroY, heroW, heroH);
  if (loaded[0]?.status === "fulfilled") {
    ctx.drawImage(loaded[0].value, heroX, heroY, heroW, heroH);
  }

  // Right-side info & palette column
  const sideX = 884;
  ctx.fillStyle = cardBg;
  ctx.fillRect(sideX, heroY, 356, heroH);
  ctx.strokeStyle = isLight ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.12)";
  ctx.strokeRect(sideX, heroY, 356, heroH);

  ctx.fillStyle = muted;
  ctx.font = "600 12px ui-monospace, Menlo, monospace";
  ctx.fillText("URL", sideX + 20, heroY + 36);
  ctx.fillStyle = fg;
  ctx.font = "400 13px ui-monospace, Menlo, monospace";
  ctx.fillText(`youtu.be/${opts.videoId}`, sideX + 20, heroY + 58);

  ctx.fillStyle = muted;
  ctx.font = "600 12px ui-monospace, Menlo, monospace";
  ctx.fillText("GENERATED", sideX + 20, heroY + 104);
  ctx.fillStyle = fg;
  ctx.font = "400 13px ui-monospace, Menlo, monospace";
  ctx.fillText(new Date().toISOString().slice(0, 10), sideX + 20, heroY + 126);

  // Extract palette from hero canvas region
  const sample = ctx.getImageData(heroX, heroY, heroW, heroH).data;
  const swatches = extractDominantColorsFromRgba(sample, 5);
  ctx.fillStyle = muted;
  ctx.font = "600 12px ui-monospace, Menlo, monospace";
  ctx.fillText("COLOR PALETTE", sideX + 20, heroY + 180);
  swatches.forEach((sw, idx) => {
    const sy = heroY + 198 + idx * 44;
    ctx.fillStyle = sw.hex;
    ctx.fillRect(sideX + 20, sy, 32, 32);
    ctx.strokeStyle = isLight ? "rgba(0,0,0,0.2)" : "rgba(255,255,255,0.2)";
    ctx.strokeRect(sideX + 20, sy, 32, 32);
    ctx.fillStyle = fg;
    ctx.font = "500 13px ui-monospace, Menlo, monospace";
    ctx.fillText(`${sw.hex}  (${sw.share}%)`, sideX + 64, sy + 21);
  });

  // Bottom row: 3 storyboard keyframes
  const tileW = 386;
  const tileH = 217;
  const tileY = 618;
  opts.frameUrls.slice(0, 3).forEach((frame, idx) => {
    const tx = 40 + idx * (tileW + 21);
    ctx.fillStyle = tileBg;
    ctx.fillRect(tx, tileY, tileW, tileH);
    const res = loaded[idx + 1];
    if (res?.status === "fulfilled") {
      ctx.drawImage(res.value, tx, tileY, tileW, tileH);
    }
    if (showLabels) {
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(tx + 8, tileY + tileH - 30, 120, 22);
      ctx.fillStyle = "#f4f4f5";
      ctx.font = "600 11px ui-monospace, Menlo, monospace";
      ctx.fillText(frame.label, tx + 16, tileY + tileH - 15);
    }
  });

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Failed to encode contact sheet PNG.");
  return blob;
}
