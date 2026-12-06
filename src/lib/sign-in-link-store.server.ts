/**
 * Database half of the copy-paste sign-in links, isolated so the mint/redeem
 * contract is testable against a real schema.
 *
 * Security shape (see sign-in-link-policy for who may mint):
 * - Copy-paste links NEVER write the `emailVerified` flag — not at mint,
 *   not at redeem. That flag is exactly what `operatorGate` and Better Auth
 *   account linking trust, and possession of a copy-paste token proves
 *   nothing about mailbox ownership (Devin PR-review P1: a minted token that
 *   returns to the caller, spent against an allowlisted address, must never
 *   promote an existing unverified account to operator). Only a real
 *   mailbox-delivered verification flow may set that flag.
 * - Minting creates/touches the account row only; existing accounts keep
 *   whatever verification state they already have.
 * - Only the SHA-256 token hash is stored; minting replaces any previous token
 *   for the address (single live link per address).
 * - Redeeming is single-use and expiry-checked and returns the bound address.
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
// NOTE: intentionally NO `emailVerified` writer lives in this module. See the
// module security contract above — copy-paste links never verify an address.

