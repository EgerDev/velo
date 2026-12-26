import assert from "node:assert/strict";
import test from "node:test";
import { ignoreClientDirective, previewClientIpPlugin } from "./vite-support.mjs";

function warningsFor(log, level = "warn") {
  const seen = [];
  ignoreClientDirective(level, log, (...args) => seen.push(args));
  return seen;
}

const directive = (name, file) => ({
  code: "MODULE_LEVEL_DIRECTIVE",
  message: `The semantics of the module level directive "${name}" in "${file}" may not be preserved when bundling.`,
});

test("only a dependency's use client notice is dropped", () => {
  assert.deepEqual(warningsFor(directive("use client", "node_modules/sonner/dist/index.mjs")), []);

  const kept = [
    directive("use client", "src/components/app-header.tsx"),
    directive("use server", "node_modules/pkg/index.mjs"),
    { code: "CIRCULAR_DEPENDENCY", message: '"use client" in "node_modules/pkg/index.mjs"' },
    { message: "uncoded" },
  ];
  for (const log of kept) assert.deepEqual(warningsFor(log), [["warn", log]]);
  assert.equal(warningsFor(directive("use client", "node_modules/a.mjs"), "error").length, 1);
});

function forwarded(req) {
  let middleware;
  previewClientIpPlugin().configurePreviewServer({ middlewares: { use: (fn) => (middleware = fn) } });
  let continued = 0;
  middleware(req, {}, () => continued++);
  assert.equal(continued, 1);
  return req;
}

test("preview forwards the socket address the way Vercel's edge does", () => {
  const req = forwarded({
    headers: { host: "127.0.0.1" },
    rawHeaders: ["Host", "127.0.0.1"],
    socket: { remoteAddress: "127.0.0.1" },
  });
  assert.equal(req.headers["x-forwarded-for"], "127.0.0.1");
  assert.deepEqual(req.rawHeaders, ["Host", "127.0.0.1", "x-forwarded-for", "127.0.0.1"]);
});

test("a caller cannot choose its own address, in either header view", () => {
  const req = forwarded({
    headers: { "x-forwarded-for": "203.0.113.9, 198.51.100.1", accept: "*/*" },
    rawHeaders: ["X-Forwarded-For", "203.0.113.9", "Accept", "*/*", "x-forwarded-for", "198.51.100.1"],
    socket: { remoteAddress: "::1" },
  });
  assert.equal(req.headers["x-forwarded-for"], "::1");
  assert.deepEqual(req.rawHeaders, ["Accept", "*/*", "x-forwarded-for", "::1"]);
});

test("a closed socket leaves no claimed address behind", () => {
  const req = forwarded({
    headers: { "x-forwarded-for": "203.0.113.9" },
    rawHeaders: ["x-forwarded-for", "203.0.113.9"],
    socket: {},
  });
  assert.equal("x-forwarded-for" in req.headers, false);
  assert.deepEqual(req.rawHeaders, []);
});
