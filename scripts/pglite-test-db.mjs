// @ts-check
/**
 * One PGLite per test process, wiped between tests.
 *
 * Booting PGLite runs initdb in WASM (~1.5 s, ~3 s CPU, ~250 MB that stays
 * resident), so an instance per test made four files cost more CPU than the
 * other 120 together. An instance left open also holds the process alive after
 * the last test, so the shared one is closed here rather than by each caller.
 *
 * initdb's output is the same every time, so the first process saves it and
 * later ones load it: ~0.5 s and ~0.75 s CPU instead.
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import { PGlite } from "@electric-sql/pglite";

/** @type {Promise<PGlite> | undefined} */
let shared;

after(async () => {
  await (await shared)?.close();
});

/**
 * Where the booted data directory is kept, keyed by PGLite's version.
 * @returns {Promise<string>}
 */
export async function snapshotPath() {
  const entry = fileURLToPath(import.meta.resolve("@electric-sql/pglite"));
  const manifest = JSON.parse(await readFile(join(dirname(entry), "..", "package.json"), "utf8"));
  const cache = fileURLToPath(new URL("../node_modules/.cache/pglite-test/", import.meta.url));
  return join(cache, `pglite-${manifest.version}.tar`);
}

/**
 * A just-booted PGLite, from the saved data directory when there is a usable
 * one. Otherwise boots from scratch and saves the result for the next process.
 * The save goes through a temporary file, so a reader never sees half a file.
 * @param {string} path from snapshotPath()
 * @returns {Promise<PGlite>}
 */
export async function bootTestDatabase(path) {
  /** @type {PGlite | undefined} */
  let loaded;
  try {
    loaded = new PGlite({ loadDataDir: new Blob([await readFile(path)]) });
    await loaded.waitReady;
    return loaded;
  } catch {
    // No snapshot yet, or one PGLite can no longer read: boot from scratch.
    await loaded?.close().catch(() => {});
  }
  const db = new PGlite();
  await db.waitReady;
  try {
    const dump = await db.dumpDataDir("none");
    const temporary = `${path}.${process.pid}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, Buffer.from(await dump.arrayBuffer()));
    await rename(temporary, path).catch(() => rm(temporary, { force: true }));
  } catch {
    // Saving is only an optimisation: a read-only checkout still runs its tests.
  }
  return db;
}

/**
 * An empty database with `migrations` applied in order. It is the same instance
 * every time: do not close it, and clear any cache keyed by the handle.
 * @param {readonly string[]} [migrations] file names under `migrations/`
 * @returns {Promise<PGlite>}
 */
export async function freshTestDatabase(migrations = []) {
  shared ??= snapshotPath().then(bootTestDatabase);
  const db = await shared;
  // Separate calls: one string is one implicit transaction, which DISCARD ALL refuses.
  await db.exec("rollback");
  await db.exec("discard all");
  await db.exec("drop schema public cascade; create schema public");
  for (const name of migrations) {
    await db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  }
  return db;
}
