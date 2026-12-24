// @ts-check
/**
 * One PGLite per test process, wiped between tests.
 *
 * Booting PGLite runs initdb in WASM (~0.5 s CPU, ~250 MB that stays resident),
 * so an instance per test made four files cost more CPU than the other 120
 * together. An instance left open also holds the process alive after the last
 * test, so the shared one is closed here rather than by each caller.
 */
import { readFile } from "node:fs/promises";
import { after } from "node:test";
import { PGlite } from "@electric-sql/pglite";

/** @type {PGlite | undefined} */
let shared;

after(async () => {
  await shared?.close();
});

/**
 * An empty database with `migrations` applied in order. It is the same instance
 * every time: do not close it, and clear any cache keyed by the handle.
 * @param {readonly string[]} [migrations] file names under `migrations/`
 * @returns {Promise<PGlite>}
 */
export async function freshTestDatabase(migrations = []) {
  shared ??= new PGlite();
  // Separate calls: one string is one implicit transaction, which DISCARD ALL refuses.
  await shared.exec("rollback");
  await shared.exec("discard all");
  await shared.exec("drop schema public cascade; create schema public");
  for (const name of migrations) {
    await shared.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  }
  return shared;
}
