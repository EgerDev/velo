/**
 * One tiny, dependency-free predicate for "is this the Node server runtime",
 * shared by the server-only guards (`db.ts`, server-fn files) so their browser
 * checks cannot be spoofed by transient `globalThis.window` mutations:
 * the PO-token BotGuard host (src/lib/po-token.server.ts) binds
 * `window`/`self`/`document` across awaits on the shared event loop, so any
 * guard that asks "is window absent?" can take the WRONG branch for a request
 * that merely interleaves with a mint. `process.versions.node` exists only on
 * the server and is untouched by that bind.
 */
export function isNodeRuntime(processRef?: unknown): boolean {
  // `arguments.length` distinguishes a live-process check from an intentional
  // `undefined` (which must read as NOT-a-server: default parameters would
  // otherwise substitute the very process being tested against).
  const ref =
    arguments.length === 0 ? (globalThis as { process?: unknown }).process : processRef;
  if (typeof ref !== "object" || ref === null) return false;
  const versions = (ref as { versions?: { node?: unknown } }).versions;
  return typeof versions?.node === "string";
}

/** PGLite boots on the Node server even while BotGuard has bound `globalThis.window`. */
export function shouldEagerBootPglite(nodeRuntime: boolean, source: "neon" | "pglite"): boolean {
  return nodeRuntime && source === "pglite";
}
