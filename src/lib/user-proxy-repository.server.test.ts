import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { freshTestDatabase } from "../../scripts/pglite-test-db.mjs";
import type { QueryResultRow } from "pg";
import type { ProxyDatabase } from "./user-proxy-repository-db.server.ts";
import { createUserProxyCompatibilityFacade } from "./user-proxy-compatibility.server.ts";
import { createUserProxyRepository, proxyHistoryPage } from "./user-proxy-repository.server.ts";
import { createCipheriv, randomBytes } from "node:crypto";
import { ProxyVaultKeyError } from "./vault-crypto.ts";
import { encryptSecret, fingerprintSecret } from "./vault-crypto.ts";

/** A well-formed envelope the current key can never open (rotation/loss). */
function foreignEnvelope(plaintext: string): string {
  const key = Buffer.from(randomBytes(32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  return [
    "v1:gcm",
    iv.toString("base64"),
    cipher.update(plaintext, "utf8").toString("base64"),
    cipher.final().toString("base64"),
  ].join(":") + ":" + Buffer.from(cipher.getAuthTag()).toString("base64");
}

const ORIGINAL_KEY = process.env.VELO_VAULT_KEY;
const ORIGINAL_PREVIOUS_KEY = process.env.VELO_VAULT_KEY_PREVIOUS;
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

after(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.VELO_VAULT_KEY;
  else process.env.VELO_VAULT_KEY = ORIGINAL_KEY;
  if (ORIGINAL_PREVIOUS_KEY === undefined) delete process.env.VELO_VAULT_KEY_PREVIOUS;
  else process.env.VELO_VAULT_KEY_PREVIOUS = ORIGINAL_PREVIOUS_KEY;
  if (ORIGINAL_NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

beforeEach(() => {
  process.env.VELO_VAULT_KEY = "repository-test-key";
  delete process.env.VELO_VAULT_KEY_PREVIOUS;
  process.env.NODE_ENV = "test";
});

async function fixture() {
  const database = await freshTestDatabase(["0004_user_proxies.sql", "0005_proxy_operations.sql"]);
  const repository = createUserProxyRepository(database);
  repository.invalidateListCache(); // keyed by handle, and the handle is shared between tests
  return { database, repository };
}

class InjectedTransactionError extends Error {
  constructor() {
    super("Injected transaction interruption");
    this.name = "InjectedTransactionError";
  }
}

function failAfterMatchingQuery(
  database: ProxyDatabase,
  pattern: RegExp,
  occurrence: number,
): ProxyDatabase {
  return {
    query: (text, params) => database.query(text, params),
    transaction: (run) =>
      database.transaction(async (transaction) => {
        let matches = 0;
        return run({
          query: async <Row extends QueryResultRow = QueryResultRow>(
            text: string,
            params: readonly unknown[] = [],
          ) => {
            const result = await transaction.query<Row>(text, params);
            if (pattern.test(text)) matches += 1;
            if (matches === occurrence) throw new InjectedTransactionError();
            return result;
          },
        });
      }),
  };
}

const FIRST = "http://alpha:sentinel-one@127.0.0.1:8080";
const SECOND = "socks5://beta:sentinel-two@127.0.0.2:1080";

test("Given a cold repository, When it lists persisted routes, Then health and order survive", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  await repository.rememberVerdict(added.id, { ok: false, exitIp: null });
  const cold = createUserProxyRepository(database);
  assert.deepEqual((await cold.list()).map(({ verdict, priority }) => ({ verdict, priority })), [
    { verdict: "unreachable", priority: 1 },
  ]);
});

test("Given two routes, When reordered, Then the swap is atomic", async () => {
  const { repository } = await fixture();
  const first = await repository.add(FIRST);
  const second = await repository.add(SECOND);
  assert.equal(first.kind, "added");
  assert.equal(second.kind, "added");
  if (first.kind !== "added" || second.kind !== "added") return;
  await repository.reorder([second.id, first.id]);
  assert.deepEqual((await repository.list()).map(({ id }) => id), [second.id, first.id]);
});

test("Given concurrent identical inserts, When committed, Then exactly one wins", async () => {
  const { database } = await fixture();
  const left = createUserProxyRepository(database);
  const right = createUserProxyRepository(database);
  const results = await Promise.all([left.add(FIRST), right.add(FIRST)]);
  assert.deepEqual(results.map(({ kind }) => kind).sort(), ["added", "duplicate"]);
  assert.equal((await left.list()).length, 1);
});

test("Given legacy rows without fingerprints, When backfilled, Then later duplicates are disabled and retained", async () => {
  const { database, repository } = await fixture();
  const encrypted = encryptSecret(FIRST);
  await database.query(
    "insert into velo_proxy (id,url_encrypted,protocol,priority,created_at) values ($1,$2,'http',1,'2025-01-01'),($3,$4,'http',2,'2025-01-02')",
    ["legacy-first", encrypted, "legacy-later", encrypted],
  );
  await repository.backfillLegacyFingerprints();
  const rows = await database.query<{ id: string; enabled: boolean; credential_fingerprint: string | null }>(
    "select id,enabled,credential_fingerprint from velo_proxy order by priority",
  );
  assert.equal(rows.rows.length, 2);
  assert.equal(rows.rows[0]?.enabled, true);
  assert.equal(rows.rows[1]?.enabled, false);
  assert.notEqual(rows.rows[0]?.credential_fingerprint, null);
  assert.equal(rows.rows[1]?.credential_fingerprint, null);
  const events = await repository.history();
  assert.equal(events.some(({ eventType, proxyId }) => eventType === "disabled" && proxyId === "legacy-later"), true);
});

test("Given a saved route with history, When deleted, Then ciphertext is removed and tombstone remains", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  await repository.delete(added.id);
  const credentials = await database.query("select url_encrypted from velo_proxy where id=$1", [added.id]);
  assert.equal(credentials.rows.length, 0);
  assert.equal((await repository.history()).some(({ eventType }) => eventType === "deleted"), true);
});

test("Given a previous-key row, When listed, Then it rotates transactionally to the current key", async () => {
  const { database, repository } = await fixture();
  process.env.VELO_VAULT_KEY = "old-repository-key";
  const encrypted = encryptSecret(FIRST);
  await database.query(
    "insert into velo_proxy (id,url_encrypted,protocol,priority) values ('rotating',$1,'http',1)",
    [encrypted],
  );
  process.env.VELO_VAULT_KEY = "new-repository-key";
  process.env.VELO_VAULT_KEY_PREVIOUS = "old-repository-key";
  assert.equal((await repository.list())[0]?.verdict, "unknown");
  delete process.env.VELO_VAULT_KEY_PREVIOUS;
  assert.equal((await createUserProxyRepository(database).list())[0]?.verdict, "unknown");
});

test("Given a completed check, When listed, Then evidence and staleness show and the password does not", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  await database.query("update velo_proxy set last_checked_at = now() - interval '2 hours' where id=$1", [added.id]);
  const seeded = (await repository.list())[0];
  assert.ok(seeded);
  await database.query(
    "insert into velo_proxy_validation_run (id, status, total_count, completed_count) values ('run-evidence', 'completed', 1, 1)",
  );
  await database.query(
    "insert into velo_proxy_validation_result (id, run_id, proxy_id, route_ref, masked_label, verdict, completed_at) values ('result-evidence', 'run-evidence', $1, $2, $3, 'healthy', now())",
    [added.id, seeded.routeRef, seeded.maskedLabel],
  );
  await database.query(
    "insert into velo_proxy_validation_evidence (id, result_id, stage, outcome, code, http_status, duration_ms, bytes_read) values ('evidence-1', 'result-evidence', 'metadata', 'passed', null, 200, 15, 32)",
  );
  repository.invalidateListCache();
  const listed = (await repository.list())[0];
  assert.equal(listed?.stale, true);
  assert.equal(listed?.evidence[0]?.stage, "metadata");
  assert.equal(listed?.evidence[0]?.outcome, "passed");
  assert.equal(listed?.evidence[0]?.httpStatus, 200);
  const serialized = JSON.stringify(listed);
  assert.equal(serialized.includes("sentinel-one"), false);
  assert.equal(serialized.includes("alpha"), false);
  assert.equal(Object.hasOwn(listed ?? {}, "exitIp"), false);
});

test("Given an undecryptable row, When listed, Then it is masked and marked misconfigured", async () => {
  const { database, repository } = await fixture();
  process.env.VELO_VAULT_KEY = "wrong-key";
  const badEnvelope = encryptSecret(FIRST);
  process.env.VELO_VAULT_KEY = "repository-test-key";
  await database.query(
    "insert into velo_proxy (id,url_encrypted,protocol,priority) values ('broken',$1,'http',1)",
    [badEnvelope],
  );
  const serialized = JSON.stringify(await repository.list());
  assert.equal(serialized.includes("sentinel-one"), false);
  assert.equal(serialized.includes("127.0.0.1"), false);
  assert.match(serialized, /misconfigured/);
});

test("Given credential sentinels nested in an error, When redacted, Then no response or event leaks them", async () => {
  const { repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  const serialized = JSON.stringify({ list: await repository.list(), history: await repository.history() });
  assert.equal(serialized.includes("sentinel-one"), false);
  assert.equal(serialized.includes("alpha"), false);
  assert.equal(serialized.includes(FIRST), false);
});

test("Given production without a stable key, When a route is added, Then storage refuses", async () => {
  const { repository } = await fixture();
  delete process.env.VELO_VAULT_KEY;
  delete process.env.BETTER_AUTH_SECRET;
  process.env.NODE_ENV = "production";
  await assert.rejects(repository.add(FIRST), /stable proxy vault key/i);
  assert.equal((await repository.history()).length, 0);
});

test("Given an encrypted production row without a stable key, When listed, Then a masked misconfigured row is returned", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  delete process.env.VELO_VAULT_KEY;
  delete process.env.BETTER_AUTH_SECRET;
  process.env.NODE_ENV = "production";
  const serialized = JSON.stringify(await createUserProxyRepository(database).list());
  assert.match(serialized, /misconfigured/);
  assert.equal(serialized.includes("sentinel-one"), false);
  assert.equal(serialized.includes("127.0.0.1"), false);
  const state = await database.query<{ enabled: boolean; eligible: boolean; last_error_code: string | null }>(
    "select enabled,eligible,last_error_code from velo_proxy where id=$1",
    [added.id],
  );
  assert.deepEqual(state.rows, [{ enabled: true, eligible: true, last_error_code: null }]);
});

test("Given compatibility rows seeded with credentials, When recursively serialized, Then no URL or credentials escape", async () => {
  const { repository } = await fixture();
  await repository.add(FIRST);
  const facade = createUserProxyCompatibilityFacade(repository);
  const output = JSON.stringify({ rows: await facade.list(), nested: { active: await facade.active() } });
  assert.equal(output.includes("url"), false);
  assert.equal(output.includes("sentinel-one"), false);
  assert.equal(output.includes("alpha"), false);
  assert.equal(output.includes("127.0.0.1"), false);
});

test("Given a mixed preclaimed and null legacy duplicate, When backfilled, Then the earliest row wins without deletion", async () => {
  const { database, repository } = await fixture();
  const encrypted = encryptSecret(FIRST);
  const fingerprint = fingerprintSecret(FIRST);
  await database.query(
    "insert into velo_proxy (id,url_encrypted,protocol,credential_fingerprint,priority,created_at) values ('null-earliest',$1,'http',null,1,'2025-01-01'),('preclaimed-later',$1,'http',$2,2,'2025-01-02')",
    [encrypted, fingerprint],
  );
  await repository.backfillLegacyFingerprints();
  const rows = await database.query<{ id: string; enabled: boolean; credential_fingerprint: string | null }>(
    "select id,enabled,credential_fingerprint from velo_proxy order by priority",
  );
  assert.deepEqual(rows.rows, [
    { id: "null-earliest", enabled: true, credential_fingerprint: fingerprint },
    { id: "preclaimed-later", enabled: false, credential_fingerprint: null },
  ]);
});

test("Given an interrupted reorder, When one priority update has executed, Then every row rolls back", async () => {
  const { database, repository } = await fixture();
  const first = await repository.add(FIRST);
  const second = await repository.add(SECOND);
  assert.equal(first.kind, "added");
  assert.equal(second.kind, "added");
  if (first.kind !== "added" || second.kind !== "added") return;
  const before = await database.query("select id,priority,url_encrypted,credential_fingerprint from velo_proxy order by priority");
  const interrupted = createUserProxyRepository(
    failAfterMatchingQuery(database, /update velo_proxy set priority=\$1 where id=\$2/, 1),
  );
  await assert.rejects(interrupted.reorder([second.id, first.id]), InjectedTransactionError);
  const after = await database.query("select id,priority,url_encrypted,credential_fingerprint from velo_proxy order by priority");
  assert.deepEqual(after.rows, before.rows);
});

test("Given interrupted previous-key rotation, When ciphertext was updated, Then ciphertext and fingerprint roll back together", async () => {
  const { database } = await fixture();
  process.env.VELO_VAULT_KEY = "old-interrupted-key";
  const encrypted = encryptSecret(FIRST);
  await database.query("insert into velo_proxy (id,url_encrypted,protocol,priority) values ('interrupted',$1,'http',1)", [encrypted]);
  process.env.VELO_VAULT_KEY = "new-interrupted-key";
  process.env.VELO_VAULT_KEY_PREVIOUS = "old-interrupted-key";
  const interrupted = createUserProxyRepository(
    failAfterMatchingQuery(database, /update velo_proxy set url_encrypted=\$1,credential_fingerprint=\$2/, 1),
  );
  await assert.rejects(interrupted.list(), InjectedTransactionError);
  const row = await database.query<{ url_encrypted: string; credential_fingerprint: string | null }>(
    "select url_encrypted,credential_fingerprint from velo_proxy where id='interrupted'",
  );
  assert.deepEqual(row.rows, [{ url_encrypted: encrypted, credential_fingerprint: null }]);
});

test("Given validation and deletion race under the lease, When both commit, Then credentials vanish and sanitized history survives", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  await Promise.all([
    repository.rememberVerdict(added.id, { ok: true, exitIp: "192.0.2.44" }),
    createUserProxyRepository(database).delete(added.id),
  ]);
  const row = await database.query("select url_encrypted,credential_fingerprint from velo_proxy where id=$1", [added.id]);
  const history = JSON.stringify(await repository.history());
  assert.equal(row.rows.length, 0);
  assert.match(history, /validated/);
  assert.match(history, /deleted/);
  assert.equal(history.includes("192.0.2.44"), false);
  assert.equal(history.includes("sentinel-one"), false);
});

test("Given the repository surface, When the operator lifecycle runs, Then only masked durable state escapes", async () => {
  const { database, repository } = await fixture();
  const first = await repository.add(FIRST);
  const second = await repository.add(SECOND);
  assert.equal(first.kind, "added");
  assert.equal(second.kind, "added");
  if (first.kind !== "added" || second.kind !== "added") return;
  const duplicate = await Promise.all([
    repository.add("http://gamma:sentinel-three@127.0.0.3:9090"),
    createUserProxyRepository(database).add("http://gamma:sentinel-three@127.0.0.3:9090"),
  ]);
  assert.deepEqual(duplicate.map(({ kind }) => kind).sort(), ["added", "duplicate"]);
  const third = duplicate.find((result) => result.kind === "added");
  assert.notEqual(third, undefined);
  if (third === undefined) return;
  await repository.reorder([second.id, first.id, third.id]);
  await repository.setEnabled(second.id, false);
  await repository.rememberVerdict(first.id, { ok: true, exitIp: "192.0.2.1" });
  const cold = createUserProxyRepository(database);
  process.env.VELO_VAULT_KEY_PREVIOUS = "repository-test-key";
  process.env.VELO_VAULT_KEY = "repository-rotated-key";
  await cold.list();
  delete process.env.VELO_VAULT_KEY_PREVIOUS;
  await cold.delete(second.id);
  const output = JSON.stringify({ list: await createUserProxyRepository(database).list(), history: await cold.history() });
  assert.equal(output.includes("sentinel-"), false);
  assert.equal(output.includes("127.0.0."), false);
  assert.equal((await cold.history()).some(({ eventType }) => eventType === "deleted"), true);
});

test("Given a cached route list, When routes change through the repository or a raw write, Then the next list sees it once invalidated", async () => {
  const { database, repository } = await fixture();
  const first = await repository.add(FIRST);
  const second = await repository.add(SECOND);
  if (first.kind !== "added" || second.kind !== "added") return assert.fail("seed failed");
  assert.equal((await repository.list()).length, 2); // warms the 30s snapshot
  await repository.setEnabled(first.id, false);
  assert.equal((await repository.list()).find((row) => row.id === first.id)?.enabled, false);
  await repository.delete(second.id);
  assert.deepEqual((await repository.list()).map(({ id }) => id), [first.id]);
  // A write that bypasses the mutators (the run store's verdict) stays cached
  // until invalidated — that is the contract proxy-run-service relies on.
  await database.query("update velo_proxy set verdict='blocked' where id=$1", [first.id]);
  assert.notEqual((await repository.list())[0]?.verdict, "blocked");
  repository.invalidateListCache();
  assert.equal((await repository.list())[0]?.verdict, "blocked");
});

test("Given a row whose credential cannot be decrypted, When it is disabled, Then configuration succeeds with a fallback label", async () => {
  const fixtureResult = await fixture();
  const { database, repository } = fixtureResult;
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  // Simulate a vault-key rotation: the stored envelope can no longer be opened.
  await database.query("update velo_proxy set url_encrypted = $1 where id = $2", [
    foreignEnvelope(FIRST),
    added.id,
  ]);
  await repository.setEnabled(added.id, false);
  const row = await database.query<{ enabled: boolean }>("select enabled from velo_proxy where id = $1", [added.id]);
  assert.equal(row.rows[0]?.enabled, false);
  // The audit event must still satisfy the masked_label schema check.
  const events = await database.query<{ masked_label: string; event_type: string }>(
    "select masked_label, event_type from velo_proxy_event order by created_at desc limit 1",
  );
  assert.match(events.rows[0]?.masked_label ?? "", /^(HTTP|SOCKS5) [0-9a-f]{8} ••••:0$/);
  // ...and the row can be re-enabled too.
  await repository.setEnabled(added.id, true);
  const rowAgain = await database.query<{ enabled: boolean }>("select enabled from velo_proxy where id = $1", [added.id]);
  assert.equal(rowAgain.rows[0]?.enabled, true);
});

test("Given an undecryptable row, When verdicts are recorded, Then they persist under the fallback label", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(SECOND);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;
  await database.query("update velo_proxy set url_encrypted = $1 where id = $2", [
    foreignEnvelope(SECOND),
    added.id,
  ]);
  await repository.rememberVerdict(added.id, { ok: false, exitIp: null });
  const row = await database.query<{ verdict: string; eligible: boolean }>(
    "select verdict, eligible from velo_proxy where id = $1",
    [added.id],
  );
  assert.equal(row.rows[0]?.verdict, "unreachable");
  const events = await database.query<{ masked_label: string }>(
    "select masked_label from velo_proxy_event order by created_at desc limit 1",
  );
  assert.match(events.rows[0]?.masked_label ?? "", /^(HTTP|SOCKS5) [0-9a-f]{8} ••••:0$/);
});

test("Given the vault key is missing in production, When a proxy is added, Then the operator-facing error is explicit", async () => {
  const original = {
    key: process.env.VELO_VAULT_KEY,
    nodeEnv: process.env.NODE_ENV,
    databaseUrl: process.env.DATABASE_URL,
  };
  delete process.env.VELO_VAULT_KEY;
  delete process.env.VELO_VAULT_KEY_PREVIOUS;
  delete process.env.BETTER_AUTH_SECRET;
  process.env.NODE_ENV = "production";
  process.env.DATABASE_URL = "postgres://shared-neon.example/db";
  try {
    const { repository } = await fixture();
    await assert.rejects(() => repository.add(FIRST), ProxyVaultKeyError);
  } finally {
    if (original.key === undefined) delete process.env.VELO_VAULT_KEY;
    else process.env.VELO_VAULT_KEY = original.key;
    if (original.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original.nodeEnv;
    if (original.databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original.databaseUrl;
  }
});

test("Given a missing vault key, When routes are listed, Then saved enablement survives key restoration", async () => {
  const { database, repository } = await fixture();
  const added = await repository.add(FIRST);
  assert.equal(added.kind, "added");
  if (added.kind !== "added") return;

  const key = process.env.VELO_VAULT_KEY;
  const nodeEnv = process.env.NODE_ENV;
  delete process.env.VELO_VAULT_KEY;
  delete process.env.BETTER_AUTH_SECRET;
  process.env.NODE_ENV = "production";
  try {
    const unavailable = await repository.list();
    assert.equal(unavailable[0]?.verdict, "misconfigured");
  } finally {
    process.env.VELO_VAULT_KEY = "repository-test-key";
    process.env.NODE_ENV = "test";
    if (key === undefined) delete process.env.VELO_VAULT_KEY;
    else process.env.VELO_VAULT_KEY = key;
    if (nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = nodeEnv;
  }

  const stored = await database.query<{ enabled: boolean; eligible: boolean }>(
    "select enabled,eligible from velo_proxy where id=$1",
    [added.id],
  );
  assert.deepEqual(stored.rows, [{ enabled: true, eligible: true }]);
  repository.invalidateListCache();
  assert.equal(await repository.withSecret(added.id, async (url) => url), new URL(FIRST).toString());
});

test("reorder uses free temporary slots even after interior deletions and huge priority gaps", async () => {
  const { database, repository } = await fixture();
  const ids = [];
  for (const name of ["a", "b", "c", "d"]) ids.push((await repository.add(`http://${name}.example`)).id);
  await repository.delete(ids[1]);
  await repository.delete(ids[2]);
  await repository.reorder([ids[3], ids[0]]);
  assert.deepEqual((await repository.list()).map((row) => row.id), [ids[3], ids[0]]);
  await database.query("update velo_proxy set priority=2147483647 where id=$1", [ids[3]]);
  await repository.reorder([ids[0], ids[3]]);
  assert.deepEqual((await repository.list()).map((row) => row.priority), [1, 2]);
});

test("history pages preserve microseconds and exact ties, and filter beyond the first page", async () => {
  const { database } = await fixture();
  await database.query(`
    insert into velo_proxy_event(id,route_ref,masked_label,event_type,created_at)
    select gen_random_uuid()::text, repeat('a',64), 'HTTP aaaaaaaa ••••:80',
      case when i=51 then 'validated' else 'added' end,
      '2026-01-01 00:00:00.123456+00'::timestamptz - (i / 3) * interval '1 microsecond'
    from generate_series(1,55) i`);
  const first = await proxyHistoryPage(database, {limit: 50});
  assert.ok(first.nextCursor);
  const second = await proxyHistoryPage(database, {limit: 50, cursor: first.nextCursor});
  assert.equal(second.items.length, 5);
  assert.equal(new Set([...first.items, ...second.items].map((row) => row.id)).size, 55);
  const checks = await proxyHistoryPage(database, {limit: 50, event: "validated", protocol: "http"});
  assert.equal(checks.items.length, 1);
  assert.ok(second.items.some((item) => item.id === checks.items[0].id));
  await database.query("delete from velo_proxy_event where id=$1", [first.nextCursor.id]);
  await assert.rejects(proxyHistoryPage(database, {limit: 50, cursor: first.nextCursor}), /stale/);
});

test("latest evidence is per route, uses a stable tie break and never revives superseded stages", async () => {
  const { database, repository } = await fixture();
  await repository.add(FIRST);
  await repository.add("http://other.example");
  const routes = await repository.list();
  for (const id of ["a", "b"]) {
    await database.query("insert into velo_proxy_validation_run(id) values ($1)", [id]);
    for (const route of routes) {
      const result = id + route.id;
      await database.query(`insert into velo_proxy_validation_result(id,run_id,proxy_id,route_ref,masked_label,verdict,completed_at)
        values($1,$2,$3,$4,$5,'healthy','2026-01-01')`, [result,id,route.id,route.routeRef,route.maskedLabel]);
      if (id === "b" && route === routes[1]) continue;
      await database.query(`insert into velo_proxy_validation_evidence(id,result_id,stage,outcome)
        values($1,$1,$2,'passed')`, [result, id === "a" ? "tls" : "connection"]);
    }
  }
  repository.invalidateListCache();
  assert.deepEqual((await repository.list()).map((route) => route.evidence.map((item) => item.stage)), [["connection"], []]);
});
