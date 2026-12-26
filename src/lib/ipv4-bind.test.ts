// test-isolation: process
// The dual-stack test temporarily replaces the process DNS lookup function.
import assert from "node:assert/strict";
import { test } from "node:test";
import dns from "node:dns";
import { createServer } from "node:http";
import net from "node:net";
import { downloadHint } from "./download-error.ts";
import { normalizeSocksUrl } from "./socks-pool.server.ts";
import { ytdlpArgv, ytdlpFamilyArgs } from "./ytdlp-auth.ts";
import { IPV6_TROUBLESHOOT } from "./youtube.ts";

test("loading YouTube networking preserves process DNS, socket, and dispatcher settings", async () => {
  // Initialize Node's own dispatcher before loading the YouTube module.
  await fetch("data:,ready");
  const legacy = Symbol.for("undici.globalDispatcher.1");
  const modern = Symbol.for("undici.globalDispatcher.2");
  const lookup = dns.lookup;
  const order = dns.getDefaultResultOrder();
  const autoSelectFamily = net.getDefaultAutoSelectFamily();
  const dispatchers = [Reflect.get(globalThis, legacy), Reflect.get(globalThis, modern)];
  await import("./ipv4-bind.server.ts");
  const family = await new Promise<number>((resolve, reject) => {
    dns.lookup("::1", { family: 6 }, (error, _address, family) => {
      if (error) reject(error);
      else resolve(family);
    });
  });
  assert.equal(family, 6);
  assert.equal(dns.lookup, lookup);
  assert.equal(dns.getDefaultResultOrder(), order);
  assert.equal(net.getDefaultAutoSelectFamily(), autoSelectFamily);
  assert.equal(Reflect.get(globalThis, legacy), dispatchers[0]);
  assert.equal(Reflect.get(globalThis, modern), dispatchers[1]);
});

test("direct YouTube fetch uses IPv4 and preserves the Request's body and signal", { timeout: 5000 }, async (t) => {
  const { fetchDirectIpv4 } = await import("./ipv4-bind.server.ts");
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(200, { "x-remote-address": req.socket.remoteAddress ?? "" });
    if (req.method === "GET") {
      res.end();
      return;
    }
    res.write(Buffer.concat(chunks));
    // Keep streaming until the caller aborts.
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "::", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  // Some hosts only return IPv4 for localhost, even with ipv6first. Give
  // both real clients the same dual-stack name and prefer IPv6 by default.
  const lookup: net.LookupFunction = (hostname, options, callback) => {
    assert.equal(hostname, "player.test");
    const v4 = { address: "127.0.0.1", family: 4 };
    const v6 = { address: "::1", family: 6 };
    const addresses = options.family === 4 ? [v4] : options.family === 6 ? [v6] : [v6, v4];
    queueMicrotask(() => {
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
  t.mock.method(dns, "lookup", lookup);
  const { port } = server.address() as net.AddressInfo;
  const url = `http://player.test:${port}/player`;
  const controller = new AbortController();
  const request = new Request(url, {
    method: "POST",
    body: "player request",
    signal: controller.signal,
  });
  const response = await fetchDirectIpv4(request);
  assert.match(response.headers.get("x-remote-address") ?? "", /^(::ffff:)?127\.0\.0\.1$/);
  const reader = response.body!.getReader();
  const { value } = await reader.read();
  assert.equal(new TextDecoder().decode(value), "player request");
  controller.abort();
  await assert.rejects(reader.read(), { name: "AbortError" });

  const ordinary = await fetch(url);
  assert.equal(ordinary.headers.get("x-remote-address"), "::1");
  await ordinary.text();
});

test("guest 403 hint points at the matching hop, not cookies first", async () => {
  const { ipv6Hint } = await import("./ipv4-bind.server.ts");
  const hint = downloadHint("blocked", true);
  assert.match(hint, /matching hop/i);
  assert.doesNotMatch(hint, /cookies\.txt/i);
  assert.match(ipv6Hint(), /matching hop/i);
});

test("SOCKS URLs resolve DNS on the hop (socks5h)", () => {
  const url = normalizeSocksUrl("socks5://8.8.8.8:1080");
  assert.equal(url, "socks5h://8.8.8.8:1080");
});

test("direct hops pin IPv4; SOCKS hops omit --force-ipv4 and keep socks5h", () => {
  const direct = ytdlpArgv({ dir: "/tmp/x", id: "jNQXAC9IVRw", itag: 18, client: "web_embedded" });
  assert.ok(direct.includes("--force-ipv4"));
  assert.equal(direct.includes("--proxy"), false);
  assert.deepEqual(ytdlpFamilyArgs(), ["--force-ipv4"]);

  const proxied = ytdlpArgv({
    dir: "/tmp/x",
    id: "jNQXAC9IVRw",
    itag: 18,
    client: "android",
    proxy: "socks5://203.0.113.9:1080",
  });
  assert.equal(proxied.includes("--force-ipv4"), false);
  assert.equal(proxied[proxied.indexOf("--proxy") + 1], "socks5h://203.0.113.9:1080");
});

test("ULA playback ip is a mismatch; IPv4 is not", async () => {
  const { isUlaAddress, diagnoseIpv6 } = await import("./ipv4-bind.server.ts");
  assert.equal(isUlaAddress("fda3:9b4d:1::aa"), true);
  assert.equal(isUlaAddress("203.0.113.9"), false);
  const diag = diagnoseIpv6({
    playbackUrl: "https://r1.googlevideo.com/videoplayback?ip=fda3:9b4d:1::aa&itag=18",
  });
  assert.equal(diag.mismatchRisk, true);
  assert.match(diag.hint ?? "", /matching hop/i);
  assert.equal(IPV6_TROUBLESHOOT.length, 3);
});

// Throwaway self-signed pair for 127.0.0.1 (valid to 2126); test-only.
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg8IcVLpRQwkUUNzzY
fYmi3f8Lbnq2aYGHg3o8MfXLhKChRANCAASeZag+7Ek+pimxf/QENX5NRgvep+OP
Ex6wPLN6YQ/GiIyW7JShdFiYe5R5a6thIuU5yHwBPbaC0fydpOLBR+PS
-----END PRIVATE KEY-----`;
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIBkDCCATagAwIBAgIUDHcRcquSuzxAmZy7qsIQ4YHQWIowCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MDkyMjIyNTAzOVoYDzIxMjYwODI5
MjI1MDM5WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAASeZag+7Ek+pimxf/QENX5NRgvep+OPEx6wPLN6YQ/GiIyW7JShdFiY
e5R5a6thIuU5yHwBPbaC0fydpOLBR+PSo2QwYjAdBgNVHQ4EFgQUpcM9zPxcvhk1
HTvJ7bfkkVUpWaYwHwYDVR0jBBgwFoAUpcM9zPxcvhk1HTvJ7bfkkVUpWaYwDwYD
VR0TAQH/BAUwAwEB/zAPBgNVHREECDAGhwR/AAABMAoGCCqGSM49BAMCA0gAMEUC
IQD+gV34oOMXmlMBqdKIFAylubBppuIPSxhocsnln1sHAwIgCPKgr79CTkK6Q3OW
Z0vZsMEeSCV7eHHOjgqs2pfEw1Q=
-----END CERTIFICATE-----`;

test("direct player fetch keeps compressed response headers over TLS", async () => {
  // HTTP/2 previously dropped response headers when using Node's bundled fetch.
  const { fetchDirectIpv4 } = await import("./ipv4-bind.server.ts");
  const { createSecureServer } = await import("node:http2");
  const { gzipSync } = await import("node:zlib");
  const body = "var scriptUrl = 'https://www.youtube.com/s/player/abc123/www-widgetapi.js';";
  const server = createSecureServer({ key: TEST_KEY, cert: TEST_CERT, allowHTTP1: true }, (_req, res) => {
    res.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" });
    res.end(gzipSync(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // Trust only the loopback fixture in this isolated worker. Keep TLS
  // verification enabled so the certificate and host are still checked.
  const tls = await import("node:tls");
  const prior = tls.getCACertificates();
  try {
    tls.setDefaultCACertificates([TEST_CERT]);
    const { port } = server.address() as { port: number };
    const res = await fetchDirectIpv4(`https://127.0.0.1:${port}/iframe_api`);
    assert.equal(res.headers.get("content-encoding"), "gzip");
    assert.equal(await res.text(), body);
  } finally {
    tls.setDefaultCACertificates(prior);
    server.close();
  }
});
