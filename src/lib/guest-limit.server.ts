/**
 * Download abuse control — identity & plans, with bucket storage delegated to
 * the durable shared store (`quota-store.server.ts`) and the math to
 * `quota-math.ts`.
 *
 * Token bucket (primary): guests can burst one 1080p mux (3 tokens, one 6)
 * then refill slowly. Sliding-window log (safety): each spend is timestamped;
 * cost ages out exactly `windowMs` later so a client cannot sit on a
 * fixed-window edge and double the rate. Identity is user id when signed in,
 * otherwise a per-browser guest id (x-velo-guest / cookie) so 100 tabs on one
 * NAT are not one bucket.
 *
 * Buckets live in Postgres/PGLite (`velo_quota_state`), keyed `guest:<id>` /
 * `user:<id>` / `ip:<addr>` / `meta:<addr>`, so the budgets are real across
 * serverless instances and cold starts (they used to reset per process Map,
 * which quietly voided every cap at scale). That guest id is client-set and
 * unsigned, so it is a fairness key, NOT a cap: on its own, rotating the
 * header once per request buys unlimited downloads. Guests therefore clear a
 * coarse per-IP backstop FIRST (`IP_PLAN`), and only then their own bucket.
 * Charging in that order also means a refused caller never mints a bucket,
 * which is what keeps the table bounded under a flood — plus an age-based
 * sweeper reclaims rows no plan window can call live debt.
 *
 * On grok.me the session rides a bearer token (partitioned cookies). Quota and
 * cookie gates must read Authorization from the download request itself.
 */
import { readSessionTokenFromHeaders } from "./session-token.ts";
import type { QuotaPlan, TakeResult } from "./quota-math.ts";
import { refundTokensShared, takeTokensShared } from "./quota-store.server.ts";

// Re-exported so the pure math keeps one home and the existing unit tests (and
// any future callers) keep their import paths.
export { pruneSpends, slidingRetryAfterSec, windowLoad } from "./quota-math.ts";
export type { QuotaPlan, Spend, TakeResult } from "./quota-math.ts";

/** Signed-in: 12-token burst, ~80 files / 10 min. */
export const USER_PLAN: QuotaPlan = {
  name: "user",
  capacity: 12,
  refillPerMs: 80 / (10 * 60_000),
  windowMax: 80,
  windowMs: 10 * 60_000,
};

/** Guest: burst of one Full HD hybrid (server + yt-dlp + audio), ~12 files / 10 min. */
export const GUEST_PLAN: QuotaPlan = {
  name: "guest",
  capacity: 6,
  refillPerMs: 12 / (10 * 60_000),
  windowMax: 12,
  windowMs: 10 * 60_000,
};

/**
 * Coarse per-IP backstop for guests.
 *
 * The per-browser guest id is what keeps 100 tabs on one NAT from sharing a
 * bucket, and that fairness goal is real — but `x-velo-guest` is set by ordinary
 * client JS with no signature, so on its own it caps nothing: rotating the
 * header once per request buys unlimited downloads. This sits behind it, sized
 * well above an honest shared NAT and low enough to bound one host's cost.
 */
export const IP_PLAN: QuotaPlan = {
  name: "ip",
  capacity: 24,
  refillPerMs: 120 / (10 * 60_000),
  windowMax: 120,
  windowMs: 10 * 60_000,
};

/**
 * Coarse per-IP backstop for cheap metadata routes (captions, channel feed,
 * non-media relay). These do not spend a download token but each fans out to
 * real upstream work — up to ~14 InnerTube calls plus a BotGuard mint for a
 * caption lookup — so an unmetered flood of attacker-chosen ids can get the
 * server IP rate-banned by YouTube. Sized generously above honest browsing.
 * Separate plan from `IP_PLAN` so metadata traffic and download traffic don't
 * drain each other's backstop.
 */
export const META_PLAN: QuotaPlan = {
  name: "meta",
  capacity: 40,
  refillPerMs: 300 / (10 * 60_000),
  windowMax: 300,
  windowMs: 10 * 60_000,
};

/** What each in-flight request actually spent, so a refund cannot land elsewhere. */
const charged = new WeakMap<Request, Array<{ key: string; plan: QuotaPlan }>>();

const GUEST_ID_RE = /^[a-z0-9_-]{8,64}$/i;

export function clientIp(request: Request): string {
  // `cf-ray` / `cf-connecting-ip` are only trustworthy when Cloudflare actually
  // fronts the origin and strips inbound copies. On a bare Vercel deploy (this
  // app's target) they are client-settable and reach the function verbatim, so
  // trusting them ahead of the platform headers lets a guest rotate the per-IP
  // backstop key at will — a spoofed `cf-ray` plus a rotating `cf-connecting-ip`
  // mints a fresh full bucket every request and defeats the cap on every
  // download route. Gate the branch behind an explicit opt-in that is only set
  // when a Cloudflare edge is really in front; default off.
  if (process.env.TRUST_CLOUDFLARE === "1") {
    const cfRay = request.headers.get("cf-ray")?.trim();
    const cfIp = request.headers.get("cf-connecting-ip")?.trim();
    if (cfRay && cfIp) return cfIp;
  }
  // On Vercel, x-vercel-forwarded-for / x-real-ip are platform-attested (the
  // edge overwrites any client-supplied copies), so they are safe to read
  // unconditionally. Prefer the vercel one and treat the nginx-convention
  // x-real-ip as a fallback for other hosts.
  const vercel = request.headers.get("x-vercel-forwarded-for")?.trim();
  if (vercel) return vercel.split(",")[0].trim();
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean);
    return hops.at(-1) || hops[0] || "local";
  }
  return "local";
}

function cookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 1) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export function readGuestId(request: Request): string | null {
  const header = request.headers.get("x-velo-guest")?.trim();
  if (header && GUEST_ID_RE.test(header)) return header;
  for (const name of ["velo-guest-id", "velo_guest"]) {
    const cookie = cookieValue(request, name);
    if (cookie && GUEST_ID_RE.test(cookie)) return cookie;
  }
  return null;
}

export function quotaIdentity(
  request: Request,
  userId: string | null,
): { key: string; plan: QuotaPlan; signedIn: boolean; guestId: string | null } {
  if (userId) return { key: `user:${userId}`, plan: USER_PLAN, signedIn: true, guestId: null };
  const guestId = readGuestId(request);
  if (guestId) return { key: `guest:${guestId}`, plan: GUEST_PLAN, signedIn: false, guestId };
  return { key: `guest:${clientIp(request)}`, plan: GUEST_PLAN, signedIn: false, guestId: null };
}

/**
 * Spend from the shared bucket for `key` (user / guest / ip / meta identity).
 * Persisted across instances; see `quota-store.server.ts` for the locking and
 * the reclaim policy.
 */
export async function takeTokens(
  key: string,
  plan: QuotaPlan,
  cost: number,
  now = Date.now(),
): Promise<TakeResult> {
  return takeTokensShared(key, plan, cost, now);
}

export function quotaHeaders(result: {
  remaining: number;
  retryAfterSec: number;
  limit: number;
}): Record<string, string> {
  return {
    "RateLimit-Limit": String(result.limit),
    "RateLimit-Remaining": String(Math.max(0, result.remaining)),
    "RateLimit-Reset": String(result.retryAfterSec),
    "Retry-After": String(result.retryAfterSec),
  };
}

/** Return tokens to the shared bucket (refunded charges that served no bytes). */
export async function refundTokens(key: string, plan: QuotaPlan, cost: number, now = Date.now()): Promise<void> {
  await refundTokensShared(key, plan, cost, now);
}

/** Resolve the signed-in person from this download request's bearer (grok.me iframe). */
export async function userIdFromDownloadRequest(request: Request): Promise<string | null> {
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  try {
    const token = readSessionTokenFromHeaders(request.headers);
    return (await getSessionUser(token || undefined))?.id ?? null;
  } catch {
    return null;
  }
}

export async function cookiesNeedSession(
  request: Request,
  cookies?: string,
): Promise<Response | null> {
  if (!cookies?.trim()) return null;
  const userId = await userIdFromDownloadRequest(request);
  if (userId) return null;
  return Response.json(
    { error: "Sign in to use a YouTube session. Guest downloads stay unlocked." },
    { status: 401 },
  );
}

export async function downloadQuotaResponse(request: Request, cost = 1): Promise<Response | null> {
  const userId = await userIdFromDownloadRequest(request);
  const ident = quotaIdentity(request, userId);

  // Guests clear the per-IP backstop FIRST. The per-browser bucket exists so
  // 100 tabs on one NAT are not one bucket, but `x-velo-guest` is client-set
  // and unsigned, so it caps nothing on its own. Charging it first would also
  // let a rotating header mint one bucket per request before being refused.
  let ipCharge: { key: string; plan: QuotaPlan } | null = null;
  if (!ident.signedIn) {
    const ipKey = `ip:${clientIp(request)}`;
    const ip = await takeTokensShared(ipKey, IP_PLAN, cost);
    if (!ip.ok) {
      return Response.json(
        {
          error:
            "Too many guest downloads from this network. Wait a few minutes, or sign in for a higher cap.",
          code: "rate",
        },
        { status: 429, headers: quotaHeaders(ip) },
      );
    }
    ipCharge = { key: ipKey, plan: IP_PLAN };
  }

  const quota = await takeTokensShared(ident.key, ident.plan, cost);
  if (quota.ok) {
    charged.set(request, ipCharge ? [{ key: ident.key, plan: ident.plan }, ipCharge] : [{ key: ident.key, plan: ident.plan }]);
    return null;
  }
  // This browser is capped but the network was not — give the IP token back.
  if (ipCharge) await refundTokensShared(ipCharge.key, ipCharge.plan, cost);
  const message = ident.signedIn
    ? "Too many downloads on this account. Wait a few minutes, then try again."
    : quota.reason === "burst"
      ? "Guest burst cap hit (one Full HD save uses a few slots). Wait a minute, or sign in for a higher cap."
      : "Guest download cap reached (about 12 files every 10 minutes). Sign in for a higher cap, or wait.";
  return Response.json(
    { error: message, code: "rate" },
    { status: 429, headers: quotaHeaders(quota) },
  );
}

/**
 * Per-IP backstop for cheap upstream-fanout routes that do not spend a download
 * token (captions, channel feed, non-media relay, server-fn lookups). No
 * session lookup — the goal is bounding anonymous fan-out by real network, not
 * billing a person; signed-in callers clear it too. Returns a 429 Response
 * when the network is over its metadata budget, else null.
 */
export async function metadataBackstopResponse(request: Request): Promise<Response | null> {
  const result = await takeTokensShared(`meta:${clientIp(request)}`, META_PLAN, 1);
  if (result.ok) return null;
  return Response.json(
    { error: "Too many requests from this network. Wait a moment, then retry.", code: "rate" },
    { status: 429, headers: quotaHeaders(result) },
  );
}

/**
 * Credit back exactly what this request was charged.
 *
 * Re-resolving the identity here would be wrong: `userIdFromDownloadRequest`
 * swallows every error and returns null, so one transient session lookup
 * failure would credit the guest bucket for a spend made against the user
 * bucket — losing the user's token and minting a free one somewhere else.
 */
export async function downloadQuotaRefund(request: Request, cost = 1): Promise<void> {
  const spent = charged.get(request);
  if (!spent) return;
  charged.delete(request);
  for (const { key, plan } of spent) {
    await refundTokensShared(key, plan, cost);
  }
}
