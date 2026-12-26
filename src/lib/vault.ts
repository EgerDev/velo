import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { parseCookieImport } from "@/lib/cookies";

/** The vault is a credential. A request with no Fetch Metadata is not this page. */
async function assertVaultBrowser(): Promise<void> {
  const { assertSameSiteRequest } = await import("@/lib/auth/isolation.server");
  assertSameSiteRequest({ requireFetchMetadata: true });
}

const cookiesSchema = z.object({
  cookies: z.string().max(400_000),
});

// Each save encrypts with a fresh IV, even for identical imports. Use the
// stored envelope's digest as an opaque revision, never a client timestamp.
const revisionSchema = z.object({ revision: z.string().regex(/^[0-9a-f]{64}$/) });

export const loadVault = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await assertVaultBrowser();
    const { getSql } = await import("@/lib/db");
    const { decryptCookiesDetailed, encryptCookies } = await import("@/lib/vault-crypto");
    const sql = await getSql();
    const rows = await sql<{ cookies: string; cookie_count: number; revision: string }>`
      select cookies, cookie_count, encode(sha256(convert_to(cookies, 'UTF8')), 'hex') as revision
      from youtube_vault where user_id = ${context.userId} limit 1
    `;
    const vault = rows[0];
    if (!vault) return null;
    // Stored encrypted at rest (or as a legacy plaintext row); only the
    // in-memory copy handed back here is cleartext. A row opened with the
    // previous key is rewritten so the next process does not need that key.
    const opened = decryptCookiesDetailed(vault.cookies);
    if (opened.key === "previous") {
      const storedCookies = encryptCookies(opened.plaintext);
      const [rotated] = await sql<{ revision: string }>`
        update youtube_vault
        set cookies = ${storedCookies}, updated_at = now()
        where user_id = ${context.userId}
          and cookies = ${vault.cookies}
        returning encode(sha256(convert_to(cookies, 'UTF8')), 'hex') as revision
      `;
      if (!rotated) throw new Error("Saved session changed. Retry loading it.");
      vault.revision = rotated.revision;
    }
    return { ...vault, cookies: opened.plaintext };
  });

export const saveVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    cookiesSchema.extend({ replaceExisting: z.boolean().default(false) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertVaultBrowser();
    const parsed = parseCookieImport(data.cookies);
    const { getSql } = await import("@/lib/db");
    const { encryptCookies } = await import("@/lib/vault-crypto");
    const sql = await getSql();
    // The raw jar is a live Google session credential — encrypt it before it
    // touches the datastore (see vault-crypto for the envelope + key config).
    const storedCookies = encryptCookies(parsed.netscape);
    const [saved] = await sql<{ count: number; revision: string }>`
      insert into youtube_vault (user_id, cookies, cookie_count, updated_at)
      values (${context.userId}, ${storedCookies}, ${parsed.count}, now())
      on conflict (user_id) do update
      set cookies = excluded.cookies,
          cookie_count = excluded.cookie_count,
          updated_at = now()
      where ${data.replaceExisting}::boolean
      returning cookie_count as count, encode(sha256(convert_to(cookies, 'UTF8')), 'hex') as revision
    `;
    return saved ?? { count: null, revision: null };
  });

export const clearVault = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => revisionSchema.parse(input))
  .handler(async ({ context, data }) => {
    await assertVaultBrowser();
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    // Compare and delete atomically. A retry after a lost response is also
    // successful if there is no row. Never transfer consent to a newer jar.
    const [deleted] = await sql`
      delete from youtube_vault where user_id = ${context.userId}
        and encode(sha256(convert_to(cookies, 'UTF8')), 'hex') = ${data.revision}
      returning 1
    `;
    if (!deleted) {
      const [current] = await sql<{ revision: string }>`
        select encode(sha256(convert_to(cookies, 'UTF8')), 'hex') as revision
        from youtube_vault where user_id = ${context.userId}
      `;
      if (current) return { ok: false as const, revision: current.revision };
    }
    return { ok: true as const };
  });

export const validateVaultSession = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => revisionSchema.parse(input))
  .handler(async ({ context, data }) => {
    await assertVaultBrowser();
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ cookies: string; cookie_count: number }>`
      select cookies, cookie_count from youtube_vault where user_id = ${context.userId}
        and encode(sha256(convert_to(cookies, 'UTF8')), 'hex') = ${data.revision}
    `;
    const vault = rows[0];
    if (!vault || !vault.cookies) {
      return { probed: false as const, error: "Saved session changed or was cleared. Reload before checking it." };
    }
    const { parseCookieImport, analyzeCookieFormat } = await import("@/lib/cookies");
    const { decryptCookiesDetailed, encryptCookies } = await import("@/lib/vault-crypto");
    const opened = decryptCookiesDetailed(vault.cookies);
    if (opened.key === "previous") {
      const storedCookies = encryptCookies(opened.plaintext);
      await sql`
        update youtube_vault
        set cookies = ${storedCookies}, updated_at = now()
        where user_id = ${context.userId}
          and cookies = ${vault.cookies}
      `;
    }
    const cookies = opened.plaintext;
    const report = analyzeCookieFormat(cookies);
    const parsed = parseCookieImport(cookies);

    const local = {
      count: parsed.count,
      hasSapisid: report.hasSapisid,
      hasSid: report.hasSid,
      hasLogin: report.hasLogin,
      format: report.format,
      sidExpiresAt: report.sidExpiresAt,
      expiredNames: report.expiredNames,
    };

    // `probed` says whether the check ran (not whether the session is valid —
    // callers branch on `probe` for the verdict); `probe` says what YOUTUBE
    // told us, and nothing else. It used to fall back
    // to "do the cookie names look right", which meant a timeout, an error
    // status, and an explicit LOGGED_IN:false all rendered as a verified live
    // session — the check could not fail. Cookie shape is reported separately
    // so the UI can say "saved but unverified" instead of inventing a verdict.
    const startedAt = Date.now();
    try {
      const { fetchDirectIpv4 } = await import("@/lib/ipv4-bind.server");
      const resp = await fetchDirectIpv4("https://www.youtube.com/", {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
          Cookie: parsed.header,
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(6000),
      });
      const latencyMs = Date.now() - startedAt;
      if (!resp.ok) {
        return {
          probed: true as const,
          probe: "unreachable" as const,
          reason: `YouTube answered ${resp.status}.`,
          latencyMs,
          ...local,
        };
      }
      const html = await resp.text();
      const flag = /"LOGGED_IN"\s*:\s*(true|false)/.exec(html)?.[1];
      if (flag === "true") {
        return { probed: true as const, probe: "live" as const, reason: null, latencyMs, ...local };
      }
      if (flag === "false") {
        return {
          probed: true as const,
          probe: "signed-out" as const,
          reason: "YouTube served this request as a signed-out visitor.",
          latencyMs,
          ...local,
        };
      }
      return {
        probed: true as const,
        probe: "unreachable" as const,
        reason: "YouTube's reply did not say whether the session is signed in.",
        latencyMs,
        ...local,
      };
    } catch {
      return {
        probed: true as const,
        probe: "unreachable" as const,
        reason: "Could not reach YouTube from the server (timed out).",
        // No answer means no round trip to report — a timeout is not latency.
        latencyMs: null,
        ...local,
      };
    }
  });
