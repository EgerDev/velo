/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction L,
 * Versions 1–10, up to 271 UTF-8 bytes) with SVG output — zero external deps.
 */

// Total data codewords & EC codewords per block for EC Level L (Versions 1..10)
const VERSION_SPEC: ReadonlyArray<{
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  alignments: readonly number[];
}> = [
  { version: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: 1, alignments: [] },
  { version: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: 1, alignments: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: 1, alignments: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: 1, alignments: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: 1, alignments: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: 2, alignments: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecPerBlock: 20, blocks: 2, alignments: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecPerBlock: 24, blocks: 2, alignments: [6, 24, 42] },
  { version: 9, size: 53, dataCodewords: 232, ecPerBlock: 30, blocks: 2, alignments: [6, 26, 46] },
  { version: 10, size: 57, dataCodewords: 274, ecPerBlock: 18, blocks: 4, alignments: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) rem[j] = rem[j + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// BCH(15, 5) format bits for EC Level L (01) and mask 0..7, XORed with 0x5412
const FORMAT_BITS_L: readonly number[] = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

// BCH(18, 6) version info for versions 7..10
const VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

export type QrMatrix = {
  version: number;
  size: number;
  modules: boolean[][];
};

function appendBits(out: number[], value: number, bitCount: number) {
  for (let i = bitCount - 1; i >= 0; i -= 1) {
    out.push((value >>> i) & 1);
  }
}

function placeFinder(modules: boolean[][], reserved: boolean[][], top: number, left: number) {
  const size = modules.length;
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const rr = top + r;
      const cc = left + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const dark =
        r >= 0 &&
        r <= 6 &&
        c >= 0 &&
        c <= 6 &&
        (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      modules[rr][cc] = dark;
      reserved[rr][cc] = true;
    }
  }
}

function placeAlignment(modules: boolean[][], reserved: boolean[][], centerR: number, centerC: number) {
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -2; c <= 2; c += 1) {
      const rr = centerR + r;
      const cc = centerC + c;
      if (reserved[rr][cc]) return;
    }
  }
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -2; c <= 2; c += 1) {
      const rr = centerR + r;
      const cc = centerC + c;
      modules[rr][cc] = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      reserved[rr][cc] = true;
    }
  }
}

function drawFormatBits(modules: boolean[][], mask: number) {
  const size = modules.length;
  const bits = FORMAT_BITS_L[mask];
  for (let i = 0; i <= 5; i += 1) modules[8][i] = Boolean((bits >>> (14 - i)) & 1);
  modules[8][7] = Boolean((bits >>> 8) & 1);
  modules[8][8] = Boolean((bits >>> 7) & 1);
  modules[7][8] = Boolean((bits >>> 6) & 1);
  for (let i = 9; i < 15; i += 1) modules[14 - i][8] = Boolean((bits >>> (14 - i)) & 1);

  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = Boolean((bits >>> i) & 1);
  for (let i = 0; i < 7; i += 1) modules[size - 7 + i][8] = Boolean((bits >>> (14 - i)) & 1);
}

function drawVersionBits(modules: boolean[][], reserved: boolean[][], version: number) {
  const bits = VERSION_BITS[version];
  if (bits == null) return;
  const size = modules.length;
  for (let i = 0; i < 18; i += 1) {
    const bit = Boolean((bits >>> i) & 1);
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    modules[a][b] = bit;
    reserved[a][b] = true;
    modules[b][a] = bit;
    reserved[b][a] = true;
  }
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  return score;
}

/** Encode a UTF-8 string (up to 271 bytes) into a standard QR matrix. */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPEC.find((v) => {
    const countBits = v.version <= 9 ? 8 : 16;
    return 4 + countBits + bytes.length * 8 <= v.dataCodewords * 8;
  });
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes, max 271).`);
  }

  const bits: number[] = [];
  appendBits(bits, 0b0100, 4); // Byte mode
  appendBits(bits, bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) appendBits(bits, b, 8);

  const totalDataBits = spec.dataCodewords * 8;
  const term = Math.min(4, totalDataBits - bits.length);
  appendBits(bits, 0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) val = (val << 1) | bits[i * 8 + b];
    dataWords[i] = val;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i += 1, p = 1 - p) {
    dataWords[i] = padBytes[p];
  }

  // Split into blocks & interleave (handles short/long block counts per ISO 18004)
  const shortCount = spec.blocks - (spec.dataCodewords % spec.blocks);
  const shortLen = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b += 1) {
    const len = b < shortCount ? shortLen : shortLen + 1;
    const slice = dataWords.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }

  const finalWords: number[] = [];
  const maxBlockLen = shortLen + (spec.dataCodewords % spec.blocks > 0 ? 1 : 0);
  for (let i = 0; i < maxBlockLen; i += 1) {
    for (const blk of dataBlocks) if (i < blk.length) finalWords.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) finalWords.push(ec[i]);
  }

  const size = spec.size;
  const base: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  placeFinder(base, reserved, 0, 0);
  placeFinder(base, reserved, 0, size - 7);
  placeFinder(base, reserved, size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    base[6][i] = i % 2 === 0;
    reserved[6][i] = true;
    base[i][6] = i % 2 === 0;
    reserved[i][6] = true;
  }

  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      placeAlignment(base, reserved, r, c);
    }
  }

  // Dark module + format info reservation
  base[size - 8][8] = true;
  reserved[size - 8][8] = true;
  for (let i = 0; i <= 8; i += 1) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) reserved[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i += 1) reserved[size - 7 + i][8] = true;

  if (spec.version >= 7) drawVersionBits(base, reserved, spec.version);

  // Place interleaved data+EC bits upward/downward in 2-column strips
  const streamBits: boolean[] = [];
  for (const w of finalWords) {
    for (let b = 7; b >= 0; b -= 1) streamBits.push(Boolean((w >>> b) & 1));
  }
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (reserved[row][c]) continue;
        base[row][c] = bitIdx < streamBits.length ? streamBits[bitIdx] : false;
        bitIdx += 1;
      }
    }
    upward = !upward;
  }

  // Pick lowest-penalty mask 0..7
  let bestModules = base;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (reserved[r][c] ? val : maskPredicate(mask, r, c) ? !val : val)),
    );
    drawFormatBits(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestModules = candidate;
    }
  }

  return { version: spec.version, size, modules: bestModules };
}

/** Render a scannable SVG string for any URL/text (quiet zone = 4 modules). */
export function buildQrSvg(text: string, opts: { fg?: string; bg?: string; pixelSize?: number } = {}): string {
  const { size, modules } = encodeQrMatrix(text);
  const quiet = 4;
  const total = size + quiet * 2;
  const fg = opts.fg ?? "#111111";
  const bg = opts.bg ?? "#ffffff";
  const px = opts.pixelSize ?? 180;

  const rects: string[] = [];
  for (let r = 0; r < size; r += 1) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && modules[r][c]) c += 1;
      rects.push(`<rect x="${start + quiet}" y="${r + quiet}" width="${c - start}" height="1"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="${bg}"/><g fill="${fg}">${rects.join("")}</g></svg>`;
}
