import assert from "node:assert/strict";
import { test } from "node:test";
import { freshTestDatabase } from "./pglite-test-db.mjs";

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
