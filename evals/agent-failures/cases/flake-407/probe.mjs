// Inject failures at the HTTP client boundary so the transport receives the
// same nested errors on every run, regardless of random ports and thread IDs.
import { createRequire } from "node:module";

let cause;
// This probe runs in its own Node process. Set the CommonJS export before the
// transport first imports Undici's named exports.
const undici = createRequire(import.meta.url)("undici");
undici.fetch = async () => {
  throw new TypeError("fetch failed", { cause });
};
const { fetchThroughExplicitProxy } = await import("./src/lib/proxy-transport.server.ts");
const codes = [];
for (cause of [
  new Error("connect ECONNREFUSED 127.0.0.1:40765"),
  new Error("407D481EDE7D0000:error:0A00010B:SSL routines:wrong version number"),
  Object.assign(new Error("Proxy response"), { statusCode: 407 }),
  new Error("Proxy response (407) !== 200 when HTTP Tunneling"),
  // A word boundary also matches the colon before a port.
  new Error("connect ECONNREFUSED 127.0.0.1:407"),
]) {
  const result = await fetchThroughExplicitProxy({
    proxyUrl: "http://127.0.0.1:40765",
    targetUrl: "http://127.0.0.1:8080/",
    allowPrivateProxyForTests: true,
    signal: AbortSignal.timeout(1000),
    maxResponseBytes: 100,
  });
  codes.push(result.error?.code);
}
console.log("PROBE_CODES=" + JSON.stringify(codes));
