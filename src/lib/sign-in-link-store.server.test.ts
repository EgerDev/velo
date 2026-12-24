import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import {
  createUserRowForLinkEmail,
  redeemCopyPasteSession,
  spendLinkTokenByEmail,
  storeLinkToken,
} from "./sign-in-link-store.server.ts";

const EMAIL = "link-owner@velo.test";
const OTHER = "somebody-else@velo.test";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

async function fixture() {
  const database = new PGlite();
  const sql = await readFile(new URL("../../migrations/0001_auth.sql", import.meta.url), "utf8");
  await database.exec(sql);
  return database;
}

test("minting creates (or touches) the account WITHOUT granting proof-of-ownership", async () => {
  const db = await fixture();
  await createUserRowForLinkEmail(db, EMAIL, "link-owner");
  const user = await db.query<{ "emailVerified": boolean; name: string }>(
    'select "emailVerified", name from "user" where email = $1',
    [EMAIL],
  );
  assert.equal(user.rows[0]?.["emailVerified"], false, "verification happens at REDEEM, not mint");
  assert.equal(user.rows[0]?.name, "link-owner");
});

test("minting does not overwrite an existing verified account's flags", async () => {
  const db = await fixture();
  await db.query(
    'insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, now(), now())',
    ["u-existing", "Real Owner", EMAIL],
  );
  await createUserRowForLinkEmail(db, EMAIL, "ignored");
  const rows = await db.query<{ id: string; "emailVerified": boolean }>(
    'select id, "emailVerified" from "user" where email = $1',
    [EMAIL],
  );
  assert.equal(rows.rows.length, 1, "no duplicate account row");
  assert.equal(rows.rows[0]?.["emailVerified"], true);
});

test("the minted token is stored hashed, single-use per address, and expires", async () => {
  const db = await fixture();
  await storeLinkToken(db, EMAIL, hash("token-hex-1"));
  const rows = await db.query<{ identifier: string; value: string }>(
    "select identifier, value from verification where identifier = $1",
    [`velo-link:${EMAIL}`],
  );
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0]?.value, hash("token-hex-1"), "only the hash is stored");
  // A second mint replaces the previous token for the same address.
  await storeLinkToken(db, EMAIL, hash("token-hex-2"));
  const after = await db.query<{ value: string }>(
    "select value from verification where identifier = $1",
    [`velo-link:${EMAIL}`],
  );
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0]?.value, hash("token-hex-2"));
});

test("redeeming spends the token and NEVER touches the verification boundary", async () => {
  // A copy-paste link proves possession of the token, nothing more. The
  // `emailVerified` flag is exactly what operator gates and Better Auth
  // account linking trust — mint/redeem must never set it (Devin PR review
  // P1: allowlisted redemption + VELO_ADMIN_EMAILS would otherwise promote an
  // unverified account to operator without mailbox access).
  const db = await fixture();
  await createUserRowForLinkEmail(db, EMAIL, "link-owner");
  await storeLinkToken(db, EMAIL, hash("spend-me"));
  const spent = await spendLinkTokenByEmail(db, hash("spend-me"));
  assert.deepEqual(spent, { email: EMAIL });
  const user = await db.query<{ "emailVerified": boolean }>(
    'select "emailVerified" from "user" where email = $1',
    [EMAIL],
  );
  assert.equal(user.rows[0]?.["emailVerified"], false, "mint/redeem never verifies");
  // Single-use: a second redeem of the same token finds nothing.
  const replay = await spendLinkTokenByEmail(db, hash("spend-me"));
  assert.equal(replay, null);
});

test("redeeming an expired or foreign token finds nothing", async () => {
  const db = await fixture();
  await storeLinkToken(db, EMAIL, hash("live-token"));
  const wrongAddress = await spendLinkTokenByEmail(db, hash("unrelated"));
  assert.equal(wrongAddress, null);
  await db.query(
    'update verification set "expiresAt" = now() - interval \'1 minute\' where identifier = $1',
    [`velo-link:${EMAIL}`],
  );
  const expired = await spendLinkTokenByEmail(db, hash("live-token"));
  assert.equal(expired, null);
});

test("a token is bound to its address and no redemption path verifies anyone", async () => {
  const db = await fixture();
  await createUserRowForLinkEmail(db, EMAIL, "link-owner");
  await createUserRowForLinkEmail(db, OTHER, "somebody-else");
  await storeLinkToken(db, OTHER, hash("token-for-other"));
  const spent = await spendLinkTokenByEmail(db, hash("token-for-other"));
  assert.deepEqual(spent, { email: OTHER });
  const owners = await db.query<{ email: string; "emailVerified": boolean }>(
    'select email, "emailVerified" from "user" where email in ($1, $2) order by email',
    [EMAIL, OTHER],
  );
  const verified = Object.fromEntries(owners.rows.map((row) => [row.email, row["emailVerified"]]));
  assert.equal(verified[OTHER], false);
  assert.equal(verified[EMAIL], false, "mint/redeem never verifies either address");
});

test("a verified account keeps its sessions and the token is not spent", async () => {
  const db = await fixture();
  await db.query(
    'insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, true, now(), now())',
    ["u-verified", "Real Owner", EMAIL],
  );
  await db.query(
    'insert into "session" (id, "expiresAt", token, "createdAt", "updatedAt", "userId") values ($1, now() + interval \'1 day\', $2, now(), now(), $3)',
    ["sess-1", "existing-session-token", "u-verified"],
  );
  await storeLinkToken(db, EMAIL, hash("do-not-spend"));
  const redeemed = await redeemCopyPasteSession(db, hash("do-not-spend"), () => null);
  assert.equal(redeemed.ok, false);
  if (!redeemed.ok) assert.match(redeemed.reason, /verified sign-in/);
  const sessions = await db.query<{ token: string }>(
    'select token from "session" where "userId" = $1',
    ["u-verified"],
  );
  assert.deepEqual(sessions.rows.map((row) => row.token), ["existing-session-token"]);
  const links = await db.query<{ value: string }>(
    'select value from "verification" where identifier = $1',
    [`velo-link:${EMAIL}`],
  );
  assert.equal(links.rows[0]?.value, hash("do-not-spend"));
});

test("an unverified local account can still redeem one session", async () => {
  const db = await fixture();
  await createUserRowForLinkEmail(db, EMAIL, "link-owner");
  await storeLinkToken(db, EMAIL, hash("local-token"));
  const redeemed = await redeemCopyPasteSession(db, hash("local-token"), () => null);
  assert.equal(redeemed.ok, true);
  const again = await redeemCopyPasteSession(db, hash("local-token"), () => null);
  assert.equal(again.ok, false);
});
