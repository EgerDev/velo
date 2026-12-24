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
import { getRequestIP } from "@tanstack/react-start/server";
import { readSessionTokenFromHeaders } from "./session-token.ts";
import type { QuotaPlan } from "./quota-math.ts";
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
 * drain each other's backstop. Capacity holds one default collection expansion plus its
 * full bulk batch (50 ids charged together). The window still refills 300
 * lookups per 10 minutes.
 */
export const META_PLAN: QuotaPlan = {
  name: "meta",
  capacity: 51,
  refillPerMs: 300 / (10 * 60_000),
  windowMax: 300,
  windowMs: 10 * 60_000,
};

/** Email sign-ups: 8 per network per 10 minutes, stored with the other buckets. */
export const SIGNUP_PLAN: QuotaPlan = {
  name: "signup",
  capacity: 8,
  refillPerMs: 8 / (10 * 60_000),
  windowMax: 8,
  windowMs: 10 * 60_000,
};

/**
 * A verified session has its own budget. A guest, or an email account that
 * never proved the mailbox, still shares the network cap — otherwise a pile
 * of fresh sign-ups each spend a full user budget from one address.
 */
export function sharesNetworkCap(signedIn: boolean, emailVerified: boolean): boolean {
  return !signedIn || !emailVerified;
}

/** What each in-flight request actually spent, so a refund cannot land elsewhere. */
type Charge = { key: string; plan: QuotaPlan; spendId: string };
const charged = new WeakMap<Request, Charge[]>();

const GUEST_ID_RE = /^[a-z0-9_-]{8,64}$/i;

function attachedSocket(request: Request, explicit?: string | null): string | null {
  const given = explicit?.trim();
  if (given) return given;
  const extra = request as Request & { context?: { clientAddress?: string }; ip?: string };
  const attached = extra.context?.clientAddress?.trim() || extra.ip?.trim();
  if (attached) return attached;
  try {
    // Socket address only. x-forwarded-for stays off: the caller can set it.
    return getRequestIP()?.trim() || null;
  } catch {
    return null;
  }
}

export function clientIp(request: Request, socketIp?: string | null): string {
  // cf-* is client-settable unless a Cloudflare edge strips inbound copies.
  if (process.env.TRUST_CLOUDFLARE === "1") {
    const cfRay = request.headers.get("cf-ray")?.trim();
    const cfIp = request.headers.get("cf-connecting-ip")?.trim();
    if (cfRay && cfIp) return cfIp;
  }
  // Vercel sets VERCEL=1 and overwrites this header. Elsewhere it is just a header.
  if (process.env.VERCEL === "1") {
    const first = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    if (first) return first;
  }
  // No attested address shares one bucket. A missing socket must not mean "unlimited".
  return attachedSocket(request, socketIp) || "local";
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

type DownloadActor =
  | { kind: "guest" }
  | { kind: "user"; id: string; emailVerified: boolean }
  | { kind: "unavailable" };

/** Session for quota. A lookup failure is not a guest: that would bill the wrong bucket. */
async function downloadActor(request: Request): Promise<DownloadActor> {
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  try {
    const token = readSessionTokenFromHeaders(request.headers);
    const user = await getSessionUser(token || undefined);
    if (!user) return { kind: "guest" };
    return { kind: "user", id: user.id, emailVerified: user.emailVerified };
  } catch {
    // A presented session that we could not check must not be billed as a guest.
    // An anonymous request whose lookup merely threw still shares the network cap.
    const presented =
      Boolean(readSessionTokenFromHeaders(request.headers)) ||
      (request.headers.get("cookie") ?? "").includes("grok-auth.session_token=");
    return presented ? { kind: "unavailable" } : { kind: "guest" };
  }
}

/** Resolve the signed-in person from this download request's bearer (grok.me iframe). */
export async function userIdFromDownloadRequest(request: Request): Promise<string | null> {
  const actor = await downloadActor(request);
  return actor.kind === "user" ? actor.id : null;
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
  const actor = await downloadActor(request);
  if (actor.kind === "unavailable") {
    return Response.json(
      { error: "Could not check this session. Try again in a moment.", code: "session" },
      { status: 503 },
    );
  }
  const ident = quotaIdentity(request, actor.kind === "user" ? actor.id : null);

  // Guests and unverified accounts clear the per-IP backstop FIRST. The
  // per-browser bucket exists so 100 tabs on one NAT are not one bucket, but
  // `x-velo-guest` is client-set and unsigned, so it caps nothing on its own.
  let ipCharge: Charge | null = null;
  if (sharesNetworkCap(ident.signedIn, actor.kind === "user" && actor.emailVerified)) {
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
    ipCharge = { key: ipKey, plan: IP_PLAN, spendId: ip.spendId };
  }

  const quota = await takeTokensShared(ident.key, ident.plan, cost).catch(async (error: unknown) => {
    if (ipCharge) await refundCharge(ipCharge);
    throw error;
  });
  if (quota.ok) {
    const charge = { key: ident.key, plan: ident.plan, spendId: quota.spendId };
    charged.set(request, ipCharge ? [charge, ipCharge] : [charge]);
    return null;
  }
  // This browser is capped but the network was not — give the IP token back.
  if (ipCharge) await refundCharge(ipCharge);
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
export async function metadataBackstopResponse(request: Request, cost = 1): Promise<Response | null> {
  if (!Number.isInteger(cost) || cost < 1 || cost > META_PLAN.capacity) {
    return Response.json(
      { error: "Too many requests from this network. Wait a moment, then retry.", code: "rate" },
      { status: 429 },
    );
  }
  const result = await takeTokensShared(`meta:${clientIp(request)}`, META_PLAN, cost);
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
export async function downloadQuotaRefund(request: Request): Promise<void> {
  const spent = charged.get(request);
  if (!spent) return;
  charged.delete(request);
  await Promise.all(spent.map(refundCharge));
}

async function refundCharge({ key, plan, spendId }: Charge): Promise<void> {
  try {
    await refundTokensShared(key, plan, spendId);
  } catch {
    console.warn("[velo quota] Could not refund download charge.");
  }
}
