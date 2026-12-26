import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Previous-key rotation cannot overwrite a newer cookie jar saved after the row was read", async (t) => {
  const schema = await readFile(new URL("../migrations/0002_youtube_vault.sql", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/lib/vault.ts", import.meta.url), "utf8");
  const updates = [...source.matchAll(/sql(?:<[^>]+>)?`\s*(update youtube_vault\s+set cookies[\s\S]*?)`;/g)];
  assert.equal(updates.length, 2, "Expected both vault cookie update paths");
  for (const update of updates) {
    assert.match(update[1], /and cookies = \$\{vault\.cookies\}/i);
  }

  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(schema);
  await db.query("insert into youtube_vault (user_id,cookies,cookie_count) values ('user','old-key-cipher',2)");

  // The save that wins the race after validateVaultSession selected the row.
  await db.query("update youtube_vault set cookies='fresh-current-cipher',updated_at=now() where user_id='user'");

  const values = {
    "context.userId": "user",
    storedCookies: "rewritten-old-cipher",
    "vault.cookies": "old-key-cipher",
  };
  for (const [, statement] of updates) {
    const params = [];
    const query = statement.replace(/\$\{([^}]+)\}/g, (_, expression) => {
      assert.ok(Object.hasOwn(values, expression), `Missing SQL parameter ${expression}`);
      return `$${params.push(values[expression])}`;
    });
    const result = await db.query(query, params);
    assert.equal(result.affectedRows, 0);
  }

  assert.deepEqual(
    (await db.query("select cookies from youtube_vault where user_id='user'")).rows,
    [{ cookies: "fresh-current-cipher" }],
  );
});

test("a delayed clear matches only the saved revision even if replaced in the same millisecond", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../migrations/0002_youtube_vault.sql", import.meta.url), "utf8"));
  const source = await readFile(new URL("../src/lib/vault.ts", import.meta.url), "utf8");
  const statement = source.match(/sql`\s*(delete from youtube_vault[\s\S]*?)`;/)[1]
    .replace("${context.userId}", "$1").replace("${data.revision}", "$2");
  const save = async (value) => (await db.query(
    `insert into youtube_vault(user_id, cookies) values ('user', $1)
     on conflict(user_id) do update set cookies=excluded.cookies
     returning encode(sha256(convert_to(cookies, 'UTF8')), 'hex') as revision`, [value],
  )).rows[0].revision;
  const before = await save("fixture A");
  const after = await save("fixture B");
  assert.equal((await db.query(statement, ["user", before])).rows.length, 0);
  assert.equal((await db.query(statement, ["user", after])).rows.length, 1);
});
