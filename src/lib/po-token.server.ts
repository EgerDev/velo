import { fetchDirectIpv4 } from "@/lib/ipv4-bind.server";
import { BotGuardClient } from "bgutils-js/botguard";
import type { WebPoSignalOutput } from "bgutils-js/shared-types";
import { buildURL, getHeaders, parseLooseJSON, USER_AGENT } from "bgutils-js/utils";
import { createColdStartToken, WebPoMinter } from "bgutils-js/webpo";
import { JSDOM } from "jsdom";
import { sliceBalancedObject } from "@/lib/bypass-parse";

type Minter = {
  mintAsWebsafeString: (binding: string) => Promise<string>;
};

type ChallengeResponse = {
  bgChallenge?: {
    program: string;
    globalName: string;
    interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: string };
  };
};

export type PoTokenInfo = {
  token: string | null;
  method: "botguard" | "cold-start" | "none";
  error: string | null;
};

// Public web client constant, also in github.com/LuanRT/BgUtils/blob/main/examples/index.ts.
const REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
// Cold-start fallbacks are the weaker degraded token, so they only get a
// short cache window: one transient mint failure must not pin the degraded
// token for the full success TTL after the BotGuard minter recovers. Applies
// to both cache keys (player:/gvs:) — they share mintPoTokenUncached's catch.
const COLD_START_TTL_MS = 90_000;

let minterPromise: Promise<Minter> | null = null;
let minterCreatedAt = 0;
let lastMinterError: string | null = null;
const tokenCache = new Map<
  string,
  { token: string; expires: number; method: PoTokenInfo["method"] }
>();
const MAX_TOKEN_CACHE = 400;

function evictTokenCache() {
  if (tokenCache.size <= MAX_TOKEN_CACHE) return;
  const now = Date.now();
  for (const [key, entry] of tokenCache) {
    if (entry.expires <= now) tokenCache.delete(key);
  }
  if (tokenCache.size > MAX_TOKEN_CACHE) {
    const iter = tokenCache.keys();
    const toDelete = tokenCache.size - MAX_TOKEN_CACHE;
    for (let i = 0; i < toDelete; i++) {
      const key = iter.next().value;
      if (key !== undefined) tokenCache.delete(key);
    }
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const originalGlobals = { window: g.window, self: g.self, document: g.document };
let bgWindow: (typeof globalThis & { yt?: { config_: unknown } }) | null = null;
let bgDom: { window: { close: () => void } } | null = null;
let bindChain = Promise.resolve();

function bindBgWindow() {
  if (!bgWindow) return;
  g.window = bgWindow;
  g.self = bgWindow;
  g.document = bgWindow.document;
}

function unbindBgWindow() {
  g.window = originalGlobals.window;
  g.self = originalGlobals.self;
  g.document = originalGlobals.document;
}

// KNOWN CONCURRENCY HAZARD (needs-design): the bind mutates process-global
// window/self/document for the whole duration of fn(), and fn() awaits real
// async work (BotGuardClient.create/snapshot, WebPoMinter.create/mint). Any
// unrelated task interleaving on the event loop during those awaits sees
// `typeof window !== "undefined"`. getSql() does not: it uses isNodeRuntime()
// (runtime-flag.ts), and the eager PGLite boot must do the same. The bind
// cannot be narrowed to the synchronous VM call: the obfuscated BotGuard
// program also reads these globals from its own async continuations, so
// narrowing is only falsifiable at runtime against live YouTube. The real
// fix — an isolated worker so globalThis is never mutated on the request
// event loop — stays deferred until it can be soak-tested. Mint correctness
// outweighs this intermittent window.
function withBgWindow<T>(fn: () => Promise<T>): Promise<T> {
  const run = bindChain.then(async () => {
    bindBgWindow();
    try {
      return await fn();
    } finally {
      unbindBgWindow();
    }
  });
  bindChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function stubCanvas(window: { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }) {
  const proto = (
    window as unknown as { HTMLCanvasElement?: { prototype: { getContext?: unknown } } }
  ).HTMLCanvasElement?.prototype;
  if (!proto || typeof proto.getContext === "function") return;
  proto.getContext = function getContext() {
    const _canvas = this as { width?: number; height?: number };
    return {
      canvas: this,
      fillStyle: "",
      strokeStyle: "",
      fillRect() {},
      clearRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      fill() {},
      stroke() {},
      fillText() {},
      strokeText() {},
      measureText() {
        return { width: 0 };
      },
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        return {
          data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
          width: w,
          height: h,
        };
      },
      putImageData() {},
      createImageData(w: number, h: number) {
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      },
      scale() {},
      translate() {},
      rotate() {},
      save() {},
      restore() {},
    };
  };
}

const MINT_FETCH_TIMEOUT_MS = 10_000;

async function createMinter(): Promise<Minter> {
  // All network I/O stays outside withBgWindow: while the fake youtube.com
  // window is bound to globalThis, every other handler on the event loop sees
  // `typeof window !== "undefined"` and takes browser branches (server-only
  // guards throw, SSR origin checks read youtube.com). The bind must only
  // span synchronous VM work, never awaits that can stall on the network —
  // and without timeouts a blackholed connection holds undici open ~300s.
  const pageResponse = await fetchDirectIpv4("https://www.youtube.com/", {
    headers: {
      accept: "*/*",
      "accept-language": "en-US,en;q=0.8",
      "user-agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(MINT_FETCH_TIMEOUT_MS),
  });
  if (!pageResponse.ok) throw new Error(`YouTube homepage ${pageResponse.status}`);
  const pageHtml = await pageResponse.text();
  if (pageHtml.includes("Sign in to confirm") || pageHtml.length < 2000) {
    throw new Error("YouTube served a bot wall instead of BotGuard.");
  }

  // These two extractions are the module's only contact surface with
  // YouTube's markup, so they match braces rather than the call syntax around
  // them — `ytcfg.set({…}, 1)`, a missing semicolon and a wrapped line are all
  // shapes YouTube ships, and a regex pinned to one of them fails the whole
  // mint (silently downgrading to the weaker cold-start token).
  const ytConfig = sliceBalancedObject(pageHtml, "ytcfg.set(");
  if (!ytConfig) throw new Error("Missing ytcfg on homepage.");
  let ytConfigParsed: unknown;
  try {
    ytConfigParsed = JSON.parse(ytConfig);
  } catch {
    // Otherwise this surfaces as a bare SyntaxError with no hint of the cause.
    throw new Error("ytcfg on the homepage was not JSON — player HTML shape changed.");
  }

  const attestation = sliceBalancedObject(pageHtml, "ytAtN");
  if (!attestation) throw new Error("Missing BotGuard challenge (ytAtN).");
  const parsed = parseLooseJSON(attestation) as { R?: ChallengeResponse };
  const challenge = parsed.R?.bgChallenge;
  if (!challenge) throw new Error("Missing bgChallenge program.");

  const interpreterUrl =
    challenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
  const script = await (
    await fetchDirectIpv4(`https:${interpreterUrl}`, {
      signal: AbortSignal.timeout(MINT_FETCH_TIMEOUT_MS),
    })
  ).text();
  if (!script.includes("function") && script.length < 100)
    throw new Error("Empty BotGuard VM script.");

  // Swap in the fresh jsdom only now that everything remote is in hand. The
  // old window is closed through bindChain, not synchronously: a mint queued
  // on the old minter may still be executing closures against it, and closing
  // it mid-mint degrades that request to a cold-start token.
  const oldDom = bgDom;
  const dom = new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>", {
    url: "https://www.youtube.com/",
    referrer: "https://www.youtube.com/",
    userAgent: USER_AGENT,
    pretendToBeVisual: true,
  });
  const window = dom.window as unknown as typeof globalThis & { yt?: { config_: unknown } };
  stubCanvas(window);
  window.yt = { config_: ytConfigParsed };
  bgDom = dom;
  bgWindow = window;
  if (oldDom) {
    bindChain = bindChain.then(() => {
      try {
        oldDom.window.close();
      } catch {
        /* already torn down */
      }
    });
  }

  const { webPoSignalOutput, botguardResponse } = await withBgWindow(async () => {
    const vm = new Function(
      "window",
      "self",
      "globalThis",
      "document",
      "location",
      "navigator",
      "yt",
      script,
    );
    vm(window, window, window, window.document, window.location, window.navigator, window.yt);

    const botGuardClient = await BotGuardClient.create({
      program: challenge.program,
      globalName: challenge.globalName,
      globalObject: window,
    });

    const signals: WebPoSignalOutput = [];
    const response = await botGuardClient.snapshot({ webPoSignalOutput: signals });
    if (!response) throw new Error("BotGuard snapshot was empty.");
    return { webPoSignalOutput: signals, botguardResponse: response };
  });

  const integrityTokenResponse = await fetchDirectIpv4(buildURL("GenerateIT", true), {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify([REQUEST_KEY, botguardResponse]),
    signal: AbortSignal.timeout(MINT_FETCH_TIMEOUT_MS),
  });
  if (!integrityTokenResponse.ok) throw new Error(`GenerateIT ${integrityTokenResponse.status}`);
  const integrityTokenJson = (await integrityTokenResponse.json()) as [
    string,
    number,
    number,
    string,
  ];
  const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] =
    integrityTokenJson;
  if (!integrityToken) throw new Error("Empty integrity token.");

  return await withBgWindow(() =>
    WebPoMinter.create(
      { integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken },
      webPoSignalOutput,
    ),
  );
}

function getMinter(): Promise<Minter> {
  if (minterPromise && Date.now() - minterCreatedAt < TOKEN_TTL_MS) {
    return minterPromise;
  }
  minterCreatedAt = Date.now();
  const pending = createMinter()
    .then((minter) => {
      lastMinterError = null;
      return minter;
    })
    .catch((err) => {
      if (minterPromise === pending) {
        minterPromise = null;
        minterCreatedAt = 0;
      }
      lastMinterError = err instanceof Error ? err.message : "BotGuard minter failed.";
      throw err;
    });
  minterPromise = pending;
  return pending;
}

export async function mintDualPoTokens(opts: {
  visitor?: string | null;
  videoId?: string | null;
}): Promise<{
  player: string | null;
  gvs: string | null;
  method: PoTokenInfo["method"];
  error: string | null;
}> {
  /**
   * Bindings (yt-dlp 2026.08 + html5_generate_content_po_token):
   * - player and GVS both bind to the video id
   * - yt-dlp #12090 wants distinct tokens per context even with the same binding
   * visitor_data is a separate extractor-arg, not the player token.
   * Sequential: both mints share one JSDOM + globalThis bind.
   */
  const binding = opts.videoId;
  if (!binding) {
    return { player: null, gvs: null, method: "none", error: null };
  }
  const player = await mintPoTokenDetailed(binding, "player");
  const gvs = await mintPoTokenDetailed(binding, "gvs");
  return {
    player: player.token,
    gvs: gvs.token,
    method: player.method !== "none" ? player.method : gvs.method,
    error: player.error || gvs.error,
  };
}

export async function mintContentPoToken(videoId: string): Promise<string | null> {
  const info = await mintPoTokenDetailed(videoId, "gvs");
  return info.token;
}

const mintInflight = new Map<string, Promise<PoTokenInfo>>();

export async function mintPoTokenDetailed(
  videoId: string,
  slot: "player" | "gvs" | "content" = "content",
): Promise<PoTokenInfo> {
  const cacheKey = `${slot}:${videoId}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return { token: cached.token, method: cached.method, error: null };
  }

  let pending = mintInflight.get(cacheKey);
  if (!pending) {
    pending = mintPoTokenUncached(videoId, slot, cacheKey).finally(() => {
      if (mintInflight.get(cacheKey) === pending) mintInflight.delete(cacheKey);
    });
    mintInflight.set(cacheKey, pending);
  }
  return pending;
}

async function mintPoTokenUncached(
  videoId: string,
  slot: "player" | "gvs" | "content",
  cacheKey: string,
): Promise<PoTokenInfo> {
  const again = tokenCache.get(cacheKey);
  if (again && again.expires > Date.now()) {
    return { token: again.token, method: again.method, error: null };
  }

  try {
    const minter = await getMinter();
    const token = await withBgWindow(() => minter.mintAsWebsafeString(videoId));
    if (!token || token.length < 20) throw new Error("Minted token was too short.");
    tokenCache.set(cacheKey, {
      token,
      method: "botguard",
      expires: Date.now() + 4 * 60 * 60 * 1000,
    });
    evictTokenCache();
    return { token, method: "botguard", error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message : lastMinterError || "BotGuard failed.";
    try {
      const token = createColdStartToken(videoId);
      tokenCache.set(cacheKey, {
        token,
        method: "cold-start",
        expires: Date.now() + COLD_START_TTL_MS,
      });
      evictTokenCache();
      return { token, method: "cold-start", error };
    } catch {
      return { token: null, method: "none", error };
    }
  }
}

export function stampPoToken(url: string, pot: string | null | undefined): string {
  if (!pot) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("pot", pot);
    parsed.searchParams.set("potc", "1");
    return parsed.toString();
  } catch {
    return url;
  }
}
