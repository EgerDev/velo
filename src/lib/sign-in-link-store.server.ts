/**
 * Database half of the copy-paste sign-in links, isolated so the mint/redeem
 * contract is testable against a real schema.
 *
 * Security shape (see sign-in-link-policy for who may mint):
 * - Minting creates/touches the account row but must NOT grant
 *   proof-of-ownership: `emailVerified` stays false until a human redeems a
 *   minted token. An account-takeover primitive must not be able to pre-verify
 *   an address — that flag is exactly what Better Auth account linking trusts.
 * - Only the SHA-256 token hash is stored; minting replaces any previous token
 *   for the address (single live link per address).
 * - Redeeming is single-use, expiry-checked, and flips `emailVerified` for the
 *   bound address only.
 */
import { randomBytes } from "node:crypto";

/**
 * The slice both executors satisfy — `Sql` (db.ts) resolves `.query<T>` to a
 * plain row array, while raw PGlite resolves it to a `rows`-shaped result.
 */
export interface LinkSql {
  query<Row = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<readonly Row[] | { rows: readonly Row[] }>;
}

const LINK_IDENTIFIER_PREFIX = "velo-link:";

async function q<Row>(link: LinkSql, text: string, params: readonly unknown[]): Promise<readonly Row[]> {
  const result = await link.query<Row>(text, params);
  // `Sql` (db.ts) resolves to a plain row[]; raw PGlite resolves to { rows }.
  if (Array.isArray(result)) return result;
  return typeof result === "object" && result !== null && "rows" in result
    ? (result as { rows: readonly Row[] }).rows
    : [];
}

export async function createUserRowForLinkEmail(sql: LinkSql, email: string, name: string): Promise<void> {
  await q(
    sql,
    'insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, false, now(), now()) on conflict ("email") do update set "updatedAt" = now()',
    [randomBytes(16).toString("hex"), name, email],
  );
}

export async function storeLinkToken(sql: LinkSql, email: string, tokenHash: string): Promise<void> {
  await q(sql, 'delete from "verification" where identifier = $1', [
    `${LINK_IDENTIFIER_PREFIX}${email}`,
  ]);
  await q(
    sql,
    'insert into "verification" (id, identifier, value, "expiresAt", "createdAt", "updatedAt") values ($1, $2, $3, now() + interval \'15 minutes\', now(), now())',
    [randomBytes(16).toString("hex"), `${LINK_IDENTIFIER_PREFIX}${email}`, tokenHash],
  );
}

/** Spend a live token; returns the bound address, or null (unknown/expired/foreign). */
export async function spendLinkTokenByEmail(sql: LinkSql, tokenHash: string): Promise<{ email: string } | null> {
  const rows = await q<{ identifier: string }>(
    sql,
    'select identifier from "verification" where value = $1 and "expiresAt" > now() limit 1',
    [tokenHash],
  );
  const row = rows[0];
  if (!row?.identifier.startsWith(LINK_IDENTIFIER_PREFIX)) return null;
  const email = row.identifier.slice(LINK_IDENTIFIER_PREFIX.length);
  // Single-use: the token (and any sibling row with the same value) dies here.
  await q(sql, 'delete from "verification" where value = $1', [tokenHash]);
  return { email };
}

/** Proof-of-ownership, granted only by a successful redeem (never by minting). */
export async function markEmailVerifiedByLinkEmail(sql: LinkSql, email: string): Promise<void> {
  await q(
    sql,
    'update "user" set "emailVerified" = true where email = $1 and "emailVerified" = false',
    [email],
  );
}
