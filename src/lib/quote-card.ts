/**
 * Pure browser Canvas generator for 1200×630 shareable Quote Card PNGs
 * directly from any transcript cue.
 */

export type QuoteCardInput = {
  quote: string;
  title: string;
  author: string;
  timestamp: string;
  accentHex?: string;
};

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(" ").length > lines.join(" ").length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[.,;:!?]?$/, "")}…`;
  }
  return lines;
}

export async function renderQuoteCardPng(input: QuoteCardInput): Promise<Blob> {
  const width = 1200;
  const height = 630;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  const accent = input.accentHex || "#ff3b5c";

  // Rich editorial dark gradient background
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, "#0b0d14");
  bg.addColorStop(0.6, "#121724");
  bg.addColorStop(1, "#181426");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Accent bar on left edge
  ctx.fillStyle = accent;
  ctx.fillRect(64, 74, 8, height - 148);

  // Quote mark glyph
  ctx.fillStyle = accent;
  ctx.font = "bold 96px Georgia, serif";
  ctx.fillText("“", 98, 152);

  // Quote body
  ctx.fillStyle = "#f8fafc";
  const quoteText = input.quote.trim();
  const fontSize = quoteText.length > 220 ? 34 : quoteText.length > 130 ? 40 : 48;
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const lines = wrapCanvasLines(ctx, quoteText, width - 200, 6);
  const lineHeight = Math.round(fontSize * 1.38);
  let y = 212;
  for (const line of lines) {
    ctx.fillText(line, 108, y);
    y += lineHeight;
  }

  // Footer divider
  ctx.fillStyle = "rgba(255,255,255,0.14)";
  ctx.fillRect(108, height - 132, width - 176, 1);

  // Attribution & timestamp pill
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "600 24px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(input.author.slice(0, 48), 108, height - 86);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "400 19px -apple-system, BlinkMacSystemFont, sans-serif";
  const cleanTitle = input.title.length > 74 ? `${input.title.slice(0, 73)}…` : input.title;
  ctx.fillText(cleanTitle, 108, height - 54);

  // Timestamp badge bottom-right
  const badge = `@ ${input.timestamp} · Velo`;
  ctx.font = "600 18px ui-monospace, SFMono-Regular, monospace";
  const badgeW = ctx.measureText(badge).width + 28;
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(width - 68 - badgeW, height - 96, badgeW, 38);
  ctx.fillStyle = accent;
  ctx.fillText(badge, width - 68 - badgeW + 14, height - 71);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode quote card PNG."))),
      "image/png",
    );
  });
}
