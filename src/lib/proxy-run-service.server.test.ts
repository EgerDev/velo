import assert from "node:assert/strict";
import { freshTestDatabase } from "../../scripts/pglite-test-db.mjs";
import { test, type TestContext } from "node:test";
import { PrioritySchema, ProxyIdSchema, type SafeProxyView } from "./proxy-operations.ts";
import { abortProxyValidationRun, createDatabaseRunStore, runAllProxyChecks, type ProxyRunStore } from "./proxy-run-service.server.ts";

import type { ProxyValidation } from "./proxy-validator.server.ts";
import { createUserProxyRepository } from "./user-proxy-repository.server.ts";

const rows: readonly SafeProxyView[] = ["a", "b", "c"].map((id, index) => ({ id: ProxyIdSchema.parse(id), routeRef: id.repeat(64), maskedLabel: `HTTP ${id.repeat(8)} ••••:80`, protocol: "http", priority: PrioritySchema.parse(index + 1), enabled: true, eligible: true, verdict: "unknown", stale: false, lastCheckedAt: null, evidence: [] }));

test("Given ordered routes and a concurrency cap, When run-all executes, Then persistence remains ordered and progress is bounded", async () => {
  // Given
  let active = 0; let peak = 0; const committed: string[] = [];
  const store: ProxyRunStore = { secret: async (id, callback) => callback(`http://${id}:80`),
    commit: async (record) => { committed.push(record.proxyId); }, finish: async () => undefined };
  // When
  const result = await runAllProxyChecks("run", rows, store, async () => { active += 1; peak = Math.max(peak, active); await Promise.resolve(); active -= 1; return { classification: { attribution: "route", verdict: "healthy" }, errorCode: null, evidence: [] }; }, 2);
  // Then
  assert.equal(peak, 2); assert.deepEqual(committed, ["a", "b", "c"]); assert.deepEqual(result, { runId: "run", total: 3, completed: 3, failed: 0, nextCursor: 3, done: true });
});

test("Given no routes, When run-all executes, Then a durable empty run completes safely", async () => {
  // Given
  let status = ""; const store: ProxyRunStore = { secret: async () => null, commit: async () => undefined, finish: async (_id, value) => { status = value; } };
  // When
  const result = await runAllProxyChecks("empty", [], store, async () => { throw new TypeError("unreachable"); }, 1);
  // Then
  assert.equal(status, "completed"); assert.equal(result.total, 0);
});

test("Given a durable commit failure, When run-all persists ordered evidence, Then the run is marked failed and rejects", async () => {
  // Given
  let status = ""; const store: ProxyRunStore = { secret: async (_id, callback) => callback("http://safe:80"), commit: async () => { throw new TypeError("commit failed"); }, finish: async (_id, value) => { status = value; } };
  // When / Then
  await assert.rejects(() => runAllProxyChecks("run", rows.slice(0, 1), store, async () => ({ classification: { attribution: "route", verdict: "healthy" }, errorCode: null, evidence: [] }), 1));
  assert.equal(status, "failed");
});

test("Given an excessive requested concurrency, When a batch runs, Then active validation never exceeds two", async () => {
  let active = 0; let peak = 0;
  const store: ProxyRunStore = { secret: async (_id, callback) => callback("http://safe:80"), commit: async () => undefined, finish: async () => undefined };
  await runAllProxyChecks("run", rows, store, async () => { active += 1; peak = Math.max(peak, active); await new Promise<void>((resolve) => setImmediate(resolve)); active -= 1; return { classification: { attribution: "route", verdict: "healthy" }, errorCode: null, evidence: [] }; }, 99);
  assert.equal(peak, 2);
});

test("Given cancellation before the next batch, When run-all checks durable state, Then no route is attempted and status is partial", async () => {
  let status = ""; let attempts = 0;
  const store: ProxyRunStore = { secret: async (_id, callback) => { attempts += 1; return callback("http://safe:80"); }, commit: async () => undefined, finish: async (_id, value) => { status = value; }, cancelled: async () => true };
  const result = await runAllProxyChecks("run", rows, store, async () => ({ classification: { attribution: "route", verdict: "healthy" }, errorCode: null, evidence: [] }), 2);
  assert.equal(attempts, 0); assert.equal(status, ""); assert.equal(result.completed, 0);
});

test("Given cancellation after the first concurrency wave, When run-all starts the next wave, Then remaining routes are not attempted", async () => {
  const many: readonly SafeProxyView[] = Array.from({ length: 6 }, (_, index) => ({ ...rows[0], id: ProxyIdSchema.parse(`cancel-${index}`), routeRef: String(index).padStart(64, "0"), priority: PrioritySchema.parse(index + 1) }));
  let cancellationChecks = 0; let status = ""; const attempted: string[] = [];
  const store: ProxyRunStore = {
    secret: async (id, callback) => { attempted.push(id); return callback("http://safe:80"); },
    commit: async () => undefined,
    finish: async (_id, value) => { status = value; },
    cancelled: async () => { cancellationChecks += 1; return cancellationChecks > 1; },
  };
  const result = await runAllProxyChecks("run", many, store, async () => ({ classification: { attribution: "route", verdict: "healthy" }, errorCode: null, evidence: [] }), 2);
  assert.deepEqual(attempted, ["cancel-0", "cancel-1"]); assert.equal(status, ""); assert.equal(result.completed, 2); assert.equal(result.done, false);
});

test("Given cancellation during an active wave, When durable state changes, Then in-flight validation receives an abort signal", async () => {
  let aborted = 0;
  const store: ProxyRunStore = {
    secret: async (_id, operation) => operation("http://safe:80"),
    commit: async () => undefined, finish: async () => undefined,
    cancelled: async () => false,
  };
  const pending = runAllProxyChecks("run", rows, store, async (_url, signal) => new Promise((resolve) => {
    signal?.addEventListener("abort", () => { aborted += 1; resolve({ classification: { attribution: "none", verdict: "unknown" }, errorCode: "caller_abort", evidence: [] }); }, { once: true });
  }), 2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  abortProxyValidationRun("run");
  const result = await pending;
  assert.equal(aborted, 2); assert.equal(result.completed, 0); assert.equal(result.nextCursor, 0); assert.equal(result.done, false);
});

const healthy = { classification: { attribution: "route", verdict: "healthy" } as const, errorCode: null, evidence: [] };
const validate = async () => healthy;

async function databaseFixture(context: TestContext, names = ["a", "b", "c"]) {
  const key = process.env.VELO_VAULT_KEY;
  process.env.VELO_VAULT_KEY = "proxy-run-test-key";
  context.after(() => {
    if (key === undefined) delete process.env.VELO_VAULT_KEY;
    else process.env.VELO_VAULT_KEY = key;
  });
  const database = await freshTestDatabase(["0004_user_proxies.sql", "0005_proxy_operations.sql"]);
  const repository = createUserProxyRepository(database);
  repository.invalidateListCache(); // keyed by handle, and the handle is shared between tests
  for (const name of names) await repository.add(`http://${name}.example:80`);
  return { database, repository, routes: await repository.list(), runs: createDatabaseRunStore(database, repository) };
}

test("Resuming a snapshot advances over a deleted route without replaying results", async (context) => {
  const { database, repository, routes, runs } = await databaseFixture(context);
  await database.query("insert into velo_proxy_validation_run (id,status,route_ids,total_count) values ('run','partial',$1,3)", [routes.map((route) => route.id)]);
  await repository.delete(routes[0].id);

  const first = await runs.resume("run", validate);
  assert.deepEqual(first, { runId: "run", total: 3, completed: 2, failed: 0, nextCursor: 3, done: true });
  assert.equal(await runs.resume("run", validate), undefined);
  const { rows: results } = await database.query<{ proxy_id: string }>("select proxy_id from velo_proxy_validation_result");
  assert.deepEqual(new Set(results.map(({ proxy_id }) => proxy_id)), new Set([routes[1].id, routes[2].id]));
});

test("Resuming repairs a legacy cursor after a reordered batch committed out of order", async (context) => {
  const { database, repository, routes, runs } = await databaseFixture(context);
  const [, , third] = routes;
  await database.query("insert into velo_proxy_validation_run (id,status,route_ids,total_count,next_cursor,completed_count) values ('run','failed',$1,3,1,1)", [routes.map((route) => route.id)]);
  await database.query("insert into velo_proxy_validation_result (id,run_id,proxy_id,route_ref,masked_label,verdict) values ('prior','run',$1,$2,$3,'healthy')", [third.id, third.routeRef, third.maskedLabel]);
  await repository.reorder([third.id, routes[1].id, routes[0].id]);

  const attempted: string[] = [];
  const progress = await runs.resume("run", async (url) => { attempted.push(new URL(url).hostname); return healthy; });
  assert.deepEqual(attempted, ["a.example", "b.example"]);
  assert.deepEqual(progress, { runId: "run", total: 3, completed: 3, failed: 0, nextCursor: 3, done: true });
});

test("After an expired running lease is reclaimed, the old worker cannot commit or finish", async (context) => {
  const { database, routes, runs } = await databaseFixture(context);
  let oldStarted!: () => void;
  const started = new Promise<void>((resolve) => { oldStarted = resolve; });
  let releaseOld!: () => void;
  const blocked = new Promise<void>((resolve) => { releaseOld = resolve; });
  const old = runs.start(routes, async () => { oldStarted(); await blocked; return healthy; }, 1, "run");
  await started;
  const replay = await runs.start([...routes].reverse(), async () => assert.fail("Replayed start must not validate"), 1, "run");
  assert.equal(replay.completed, 0);
  assert.equal(await runs.resume("run", validate), undefined);
  await database.query("update velo_proxy_validation_run set lease_expires_at=now()-interval '1 second' where id='run'");
  assert.equal((await runs.get("run"))?.status, "partial");
  let currentStarted!: () => void;
  const takeover = new Promise<void>((resolve) => { currentStarted = resolve; });
  let releaseCurrent!: () => void;
  const currentBlocked = new Promise<void>((resolve) => { releaseCurrent = resolve; });
  const current = runs.resume("run", async () => { currentStarted(); await currentBlocked; return healthy; });
  await takeover;

  releaseOld();
  const staleProgress = await old;
  assert.equal(staleProgress.completed, 0);
  const { rows: [owned] } = await database.query<{ status: string; lease_token: string | null }>("select status,lease_token from velo_proxy_validation_run where id='run'");
  assert.equal(owned.status, "running");
  assert.ok(owned.lease_token);
  releaseCurrent();
  assert.equal((await current)?.completed, 3);
  const { rows: verdicts } = await database.query<{ full_passes: number }>("select full_passes from velo_proxy");
  assert.deepEqual(verdicts.map(({ full_passes }) => full_passes), [1, 1, 1]);
  assert.deepEqual(await runs.start([], async () => assert.fail("Completed run must not restart"), 1, "run"), await current);
});

test("A legacy run with all results but no finalization can still be resumed", async (context) => {
  const { database, routes, runs } = await databaseFixture(context);
  const [route] = routes;
  await database.query(
    "insert into velo_proxy_validation_run (id,status,route_ids,total_count,next_cursor,completed_count) values ('run','running',$1,1,1,1)",
    [[route.id]],
  );
  await database.query("insert into velo_proxy_validation_result (id,run_id,proxy_id,route_ref,masked_label,verdict) values ('prior','run',$1,$2,$3,'healthy')", [route.id, route.routeRef, route.maskedLabel]);

  assert.equal((await runs.get("run"))?.done, false);
  const recovered = await runs.resume("run", async () => assert.fail("The committed route must not run again"));
  assert.equal(recovered?.done, true);
  assert.equal((await runs.get("run"))?.status, "completed");
});

test("A durable cancellation fences a result that arrives before the next poll", async (context) => {
  const { database, routes, runs } = await databaseFixture(context);
  const progress = await runs.start(routes, async () => {
    // Model an operator request handled in another process.
    await database.query("update velo_proxy_validation_run set cancel_requested=true,status='cancelled' where id='run'");
    return healthy;
  }, 1, "run");

  assert.equal(progress.completed, 0);
  assert.equal(await runs.resume("run", validate), undefined);
  assert.deepEqual((await database.query("select status,completed_count from velo_proxy_validation_run where id='run'")).rows, [{ status: "cancelled", completed_count: 0 }]);
});

test("An asynchronous cancellation poll can retry after a read error", async (context) => {
  context.mock.timers.enable({ apis: ["setInterval"] });
  let reads = 0;
  let started!: () => void;
  const validating = new Promise<void>((resolve) => { started = resolve; });
  const store: ProxyRunStore = {
    secret: async (_id, callback) => callback("http://safe:80"),
    commit: async () => assert.fail("Cancellation must prevent a commit"),
    finish: async () => undefined,
    cancelled: async () => {
      reads += 1;
      if (reads === 2) throw new Error("transient read");
      return reads > 2;
    },
  };
  const pending = runAllProxyChecks("run", rows, store, (_url, signal) => new Promise((resolve) => {
    signal?.addEventListener("abort", () => resolve(healthy), { once: true });
    started();
  }), 1);
  await validating;
  context.mock.timers.tick(250);
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.mock.timers.tick(250);
  assert.equal((await pending).completed, 0);
});

test("A resumed batch keeps the original order and can finish after a route disappears during validation", async (context) => {
  const names = Array.from({ length: 10 }, (_, index) => `route-${index}`);
  const { repository, routes, runs } = await databaseFixture(context, names);
  const first = await runs.start(routes, validate, 2, "run");
  assert.deepEqual(first, { runId: "run", total: 10, completed: 8, failed: 0, nextCursor: 8, done: false });
  await repository.reorder(routes.map((route) => route.id).reverse());

  const attempted: string[] = [];
  const second = await runs.resume("run", async (url) => {
    const host = new URL(url).hostname;
    attempted.push(host);
    if (host === "route-9.example") await repository.delete(routes[9].id);
    return healthy;
  });

  assert.deepEqual(attempted, ["route-8.example", "route-9.example"]);
  assert.deepEqual(second, { runId: "run", total: 10, completed: 9, failed: 0, nextCursor: 10, done: true });
});

test("Cancelling between batches persists a terminal status and prevents resume", async (context) => {
  const { database, runs } = await databaseFixture(context);
  await database.query("insert into velo_proxy_validation_run (id,status,total_count) values ('run','partial',3)");

  await runs.cancel("run");
  assert.deepEqual(await runs.get("run"), {
    runId: "run", status: "cancelled", cancelRequested: true,
    total: 3, completed: 0, failed: 0, nextCursor: 0, done: false,
  });
  assert.equal(await runs.resume("run", validate), undefined);
  assert.equal((await database.query("select id from velo_proxy_validation_run where id='run' and completed_at is not null")).rows.length, 1);
});

test("A misconfigured ineligible route can be retested and recovered by consecutive full passes", async (context) => {
  const { database, repository, runs } = await databaseFixture(context, ["held"]);
  const [seed] = await repository.list();
  await database.query("update velo_proxy set eligible=false,verdict='misconfigured' where id=$1", [seed.id]);
  repository.invalidateListCache();
  const [route] = await repository.list();
  assert.equal(route.eligible, false);
  assert.equal(route.verdict, "misconfigured");

  let attempts = 0;
  const pass = async () => { attempts += 1; return healthy; };
  const first = await runs.start([route], pass, 1);
  assert.equal(attempts, 1);
  assert.equal(first.failed, 0);
  const afterFirst = await database.query<{ eligible: boolean; verdict: string }>("select eligible,verdict from velo_proxy where id=$1", [route.id]);
  assert.deepEqual(afterFirst.rows, [{ eligible: false, verdict: "healthy" }]);

  await runs.start([route], pass, 1);
  assert.equal(attempts, 2);
  const afterSecond = await database.query<{ eligible: boolean; verdict: string }>("select eligible,verdict from velo_proxy where id=$1", [route.id]);
  assert.deepEqual(afterSecond.rows, [{ eligible: true, verdict: "healthy" }]);
});

test("disabled routes are excluded up front and a disable during validation prevents a stale verdict", async (context) => {
  const { database, repository, routes, runs } = await databaseFixture(context);
  await repository.setEnabled(routes[0].id, false);
  const attempted: string[] = [];
  const result = await runs.start(await repository.list(), async (url) => {
    const host = new URL(url).hostname;
    attempted.push(host);
    if (host === "b.example") {
      await repository.setEnabled(routes[1].id, false);
      return { classification: { attribution: "route", verdict: "unreachable" }, errorCode: "timeout", evidence: [] };
    }
    return healthy;
  }, 1, "run");
  assert.deepEqual(attempted, ["b.example", "c.example"]);
  assert.deepEqual(result, { runId: "run", total: 2, completed: 1, failed: 0, nextCursor: 2, done: true });
  for (const route of routes.slice(0, 2)) await repository.setEnabled(route.id, true);
  const after = await repository.list();
  assert.ok(after.slice(0, 2).every((row) => row.eligible && row.verdict === "unknown"));
  assert.equal((await database.query("select id from velo_proxy_validation_result")).rows.length, 1);
  const checked = (await repository.history()).filter((item) => item.eventType === "validated");
  assert.deepEqual(checked.map((item) => item.proxyId), [routes[2].id]);
});

test("an early cancellation reserves the key before the delayed start reaches the database", async (context) => {
  const { runs, routes } = await databaseFixture(context);
  await runs.cancel("early");
  const result = await runs.start(routes, async () => assert.fail("cancelled before start"), 2, "early");
  assert.equal(result.completed, 0);
  assert.equal((await runs.get("early"))?.status, "cancelled");
});

test("committed validations show once in history, and clearing removes cached stages immediately", async (context) => {
  const { runs, routes, repository } = await databaseFixture(context);
  await runs.start(routes, async () => ({
    ...healthy, evidence: [{ stage: "connection", outcome: "passed", code: null, durationMs: null, httpStatus: null, bytesRead: null }],
  }), 2, "once");
  await runs.start(routes, validate, 2, "once");
  assert.equal((await repository.history()).filter((event) => event.eventType === "validated").length, 3);
  await repository.delete(routes[1].id);
  assert.deepEqual((await repository.list()).map((row) => row.evidence.length), [1, 1]);
  await repository.clearHistory();
  assert.deepEqual((await repository.list()).map((row) => row.evidence.length), [0, 0]);
  const events = await repository.history();
  assert.ok(events.some((event) => event.eventType === "deleted"));
  assert.ok(events.every((event) => event.eventType !== "validated"));
});

test("a route disabled before secret lookup cannot be marked misconfigured after re-enabling", async (context) => {
  const { repository, routes, runs } = await databaseFixture(context);
  await repository.setEnabled(routes[0].id, false);
  const result = await runs.start(routes, async () => {
    await repository.setEnabled(routes[0].id, true);
    return healthy;
  }, 2);
  assert.equal(result.completed, 2);
  assert.equal(result.failed, 0);
  const [first] = await repository.list();
  assert.equal(first.verdict, "unknown");
  assert.equal(first.eligible, true);
});

test("clearing evidence retains cancellation keys for delayed and replayed starts", async (context) => {
  const { routes, database, repository, runs } = await databaseFixture(context, Array.from({ length: 9 }, (_, i) => "p" + i));
  await runs.start(routes, validate, 2, "interrupted");
  await runs.cancel("interrupted");
  await runs.cancel("early");
  await repository.clearHistory();
  for (const id of ["early", "interrupted"]) {
    await runs.start(routes, async () => assert.fail("cancelled id cannot restart"), 2, id);
    assert.equal((await runs.get(id))?.status, "cancelled");
  }
  assert.deepEqual((await database.query("select * from velo_proxy_validation_result")).rows, []);
  assert.deepEqual((await database.query("select route_ids from velo_proxy_validation_run")).rows, [{ route_ids: [] }, { route_ids: [] }]);
});

test("a disable and re-enable invalidates an in-flight check even when the route is enabled at commit", async (context) => {
  const { routes, repository, runs } = await databaseFixture(context, ["a"]);
  const [route] = routes;
  const result = await runs.start(routes, async () => {
    await repository.setEnabled(route.id, false);
    await repository.setEnabled(route.id, true);
    return { classification: { attribution: "configuration", verdict: "misconfigured" }, errorCode: "credential_missing", evidence: [] };
  }, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.completed, 0);
  assert.equal((await repository.list())[0].eligible, true);
});

test("health and order changes during a check keep its verdict, but a re-enable or new credential drops it", async (context) => {
  const { database, repository, routes, runs } = await databaseFixture(context);
  const completed = async (runId: string, change: () => Promise<unknown>) => {
    const result = await runs.start([routes[0]], async () => { await change(); return healthy; }, 1, runId);
    assert.equal(result.done, true);
    return result.completed;
  };
  const id = routes[0].id;
  assert.equal(await completed("health", () => repository.rememberVerdict(id, { ok: true, exitIp: null })), 1);
  assert.equal(await completed("order", () => repository.reorder(routes.map((route) => route.id).reverse())), 1);
  assert.equal(await completed("toggle", async () => {
    await repository.setEnabled(id, false);
    await repository.setEnabled(id, true);
  }), 0);
  assert.equal(await completed("credential", () =>
    database.query("update velo_proxy set url_encrypted=url_encrypted||'x' where id=$1", [id])), 0);
});

test("a finished check counts at once, so a later check of the same route follows it", async (context) => {
  const failed = (verdict: "misconfigured" | "unreachable", errorCode: "proxy_authentication_failed" | "timeout"): ProxyValidation => ({
    classification: verdict === "misconfigured" ? { attribution: "configuration", verdict } : { attribution: "route", verdict },
    errorCode, evidence: [],
  });
  const down = failed("unreachable", "timeout");
  const cases = [
    { name: "recovery", held: false, first: failed("misconfigured", "proxy_authentication_failed"), second: healthy,
      expected: { verdict: "healthy", eligible: false, hard_failures: 0, full_passes: 1 } },
    { name: "two failures", held: false, first: down, second: down,
      expected: { verdict: "unreachable", eligible: false, hard_failures: 2, full_passes: 0 } },
    { name: "two passes", held: true, first: healthy, second: healthy,
      expected: { verdict: "healthy", eligible: true, hard_failures: 0, full_passes: 2 } },
  ];
  for (const { name, held, first, second, expected } of cases) {
    const { database, routes, runs } = await databaseFixture(context, ["a", "b"]);
    if (held) await database.query("update velo_proxy set eligible=false where id=$1", [routes[0].id]);
    const batch = await runs.start(routes, async (url) => {
      if (new URL(url).hostname === "a.example") return first;
      // Route b is slow. Route a must be stored before b finishes.
      for (let tries = 0; ; tries += 1) {
        const { rows } = await database.query("select id from velo_proxy_validation_result where run_id='batch'");
        if (rows.length === 1) break;
        assert.ok(tries < 200, `${name}: the finished check waited for the slow one`);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      }
      await runs.start([routes[0]], async () => second, 1, "single");
      return healthy;
    }, 2, "batch");
    assert.deepEqual([batch.completed, batch.nextCursor, batch.done], [2, 2, true], name);
    const { rows } = await database.query("select verdict,eligible,hard_failures,full_passes from velo_proxy where id=$1", [routes[0].id]);
    assert.deepEqual(rows, [expected], name);
  }
});
