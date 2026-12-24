import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Previous-key rotation cannot overwrite a newer cookie jar saved after the row was read", async (t) => {
  const schema = await readFile(new URL("../migrations/0002_youtube_vault.sql", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/lib/vault.ts", import.meta.url), "utf8");
  const updates = [...source.matchAll(/sql`\s*(update youtube_vault\s+set cookies[\s\S]*?)`;/g)];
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
  const params = [];
  const query = updates[0][1].replace(/\$\{([^}]+)\}/g, (_, expression) => {
    assert.ok(Object.hasOwn(values, expression), `Missing SQL parameter ${expression}`);
    return `$${params.push(values[expression])}`;
  });
  await db.query(query, params);

  assert.deepEqual(
    (await db.query("select cookies from youtube_vault where user_id='user'")).rows,
    [{ cookies: "fresh-current-cipher" }],
  );
});
