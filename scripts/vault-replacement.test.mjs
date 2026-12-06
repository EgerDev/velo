import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Saving to an occupied vault requires replacement confirmation", async (t) => {
  const schema = await readFile(new URL("../migrations/0002_youtube_vault.sql", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/lib/vault.ts", import.meta.url), "utf8");
  const insert = source.match(/sql(?:<[^>]+>)?`(\s*insert into youtube_vault\b[^`]+)`/i)?.[1];
  assert.ok(insert, "Expected the production vault write query");

  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(schema);

  async function save(cookies, replaceExisting = false) {
    const values = {
      "context.userId": "test-user",
      storedCookies: cookies,
      "parsed.count": 2,
      "data.replaceExisting": replaceExisting,
    };
    const params = [];
    const query = insert.replace(/\$\{([^}]+)\}/g, (_, expression) => {
      assert.ok(Object.hasOwn(values, expression), `Missing SQL parameter ${expression}`);
      return `$${params.push(values[expression])}`;
    });
    return db.query(query, params);
  }

  await save("first-jar");
  const declined = await save("unconfirmed-jar");
  assert.equal(declined.affectedRows, 0);
  assert.deepEqual((await db.query("select cookies from youtube_vault")).rows, [{ cookies: "first-jar" }]);

  await save("confirmed-jar", true);
  assert.deepEqual((await db.query("select cookies from youtube_vault")).rows, [{ cookies: "confirmed-jar" }]);
});
