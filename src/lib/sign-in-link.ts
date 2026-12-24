import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  rateLimited,
  signInLinkAvailability,
  signInLinkDenial,
  type RateState,
  type SignInLinkAvailability,
} from "@/lib/sign-in-link-policy";

/**
 * The token is handed back to the caller rather than emailed, so this endpoint
 * is only as safe as the gate in front of it. See `sign-in-link-policy` for the
 * rules and the environment variables that open it.
 */
async function availability(): Promise<SignInLinkAvailability> {
  const { authConfigured } = await import("@/lib/auth/server");
  return signInLinkAvailability({
    override: process.env.VELO_SIGNIN_LINK,
    allowlist: process.env.VELO_SIGNIN_LINK_EMAILS,
    authConfigured,
    production: process.env.NODE_ENV === "production",
    databaseConfigured: Boolean(process.env.DATABASE_URL?.trim()),
  });
}

/** Per-process throttle; minting writes a user row and a verification row. */
const attempts: RateState = new Map();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const PER_EMAIL_LIMIT = 5;
const PER_IP_LIMIT = 10;

async function throttle(email: string): Promise<void> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { clientIp } = await import("@/lib/guest-limit.server");
  let ip = "unknown";
  try {
    const request = getRequest();
    if (request) ip = clientIp(request);
  } catch {
    // No request context (a direct server-side call) — the per-email limit
    // still applies.
  }
  const now = Date.now();
  // Evaluate both so a tripped IP doesn't stop the address from being counted.
  const ipHit = rateLimited(attempts, `ip:${ip}`, now, PER_IP_LIMIT, RATE_WINDOW_MS);
  const emailHit = rateLimited(attempts, `email:${email}`, now, PER_EMAIL_LIMIT, RATE_WINDOW_MS);
  if (ipHit || emailHit) {
    throw new Error("Too many sign-in link requests. Wait a few minutes, then try again.");
  }
}

/** Whether the login page should offer the sign-in-link option at all. */
export const signInLinkStatus = createServerFn({ method: "GET" }).handler(async () => {
  const available = await availability();
  const { federatedAuthConfigured } = await import("@/lib/auth/server");
  return { federatedAuthConfigured, enabled: available.enabled, restricted: available.allowlist.length > 0 };
});

const emailSchema = z
  .object({
    email: z.string().trim().email().max(200),
    origin: z.string().max(200).optional(),
  })
  .transform((value) => ({
    email: value.email.toLowerCase(),
    origin: value.origin,
  }));

const tokenSchema = z.object({
  token: z.string().min(16).max(128),
});

function displayName(email: string) {
  return email.split("@")[0] || "Velo";
}

async function hashToken(token: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(token).digest("hex");
}

export const requestSignInLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => emailSchema.parse(input))
  .handler(async ({ data }) => {
    const available = await availability();
    const denial = signInLinkDenial(data.email, available);
    // Refuse before touching the database: minting upserts a user row for the
    // address, so an ungated endpoint also creates accounts on demand.
    if (denial) throw new Error(denial);
    await throttle(data.email);
    const { randomBytes } = await import("node:crypto");
    const { getSql } = await import("@/lib/db");
    const { createUserRowForLinkEmail, storeLinkToken } = await import(
      "@/lib/sign-in-link-store.server"
    );
    const sql = await getSql();
    const token = randomBytes(24).toString("hex");
    // Minting touches the account but does NOT mark the address verified.
    // Holding the token is not proof of the mailbox.
    await createUserRowForLinkEmail(sql, data.email, displayName(data.email));
    await storeLinkToken(sql, data.email, await hashToken(token));
    const path = `/login?link=${token}`;
    return { path, expiresMinutes: 15 };
  });

export const redeemSignInLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => tokenSchema.parse(input))
  .handler(async ({ data }) => {
    // Also gated: a token minted before the operator closed the flow must not
    // still be spendable afterwards.
    const available = await availability();
    if (!available.enabled) throw new Error(available.reason);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const { redeemCopyPasteSession } = await import("@/lib/sign-in-link-store.server");
    const tokenHash = await hashToken(data.token);
    const redeemed = await redeemCopyPasteSession(
      sql,
      tokenHash,
      (email) => signInLinkDenial(email, available),
    );
    if (!redeemed.ok) throw new Error(redeemed.reason);
    return { token: redeemed.token };
  });
