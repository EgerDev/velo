import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bootTestDatabase, freshTestDatabase } from "./pglite-test-db.mjs";

test("a fresh database carries no tables, rows or settings over from the previous test", async () => {
  const first = await freshTestDatabase(["0006_quota_state.sql"]);
  await first.query("insert into velo_quota_state (key, plan, tokens, updated_at, spends) values ('k','guest',1,now(),'[]')");
  await first.exec("create table leftover (id int); set statement_timeout = 1234; begin;");

  const second = await freshTestDatabase(["0006_quota_state.sql"]);
  const rows = await second.query("select count(*)::int as count from velo_quota_state");
  assert.deepEqual(rows.rows, [{ count: 0 }]);
  const tables = await second.query("select table_name from information_schema.tables where table_schema = 'public'");
  assert.deepEqual(tables.rows, [{ table_name: "velo_quota_state" }]);
  const timeout = await second.query("show statement_timeout");
  assert.deepEqual(timeout.rows, [{ statement_timeout: "0" }]);
});

test("an unreadable snapshot is replaced by a fresh boot that the next process can load", async () => {
  const dir = await mkdtemp(join(tmpdir(), "velo-pglite-snapshot-"));
  try {
    const path = join(dir, "snapshot.tar");
    await writeFile(path, "not a data directory");

    const booted = await bootTestDatabase(path);
    assert.deepEqual((await booted.query("select 1 as one")).rows, [{ one: 1 }]);
    await booted.close();
    assert.notEqual(await readFile(path, "utf8").catch(() => ""), "not a data directory");
    const saved = (await stat(path)).mtimeMs;

    const loaded = await bootTestDatabase(path);
    assert.deepEqual((await loaded.query("select 2 as two")).rows, [{ two: 2 }]);
    await loaded.close();
    // A fresh boot would have saved again; loading leaves the file alone.
    assert.equal((await stat(path)).mtimeMs, saved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
