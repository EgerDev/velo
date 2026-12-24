import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ProxyRepositoryUnavailableError, ProxyRouteUnavailableError, proxiedFetch } from "./user-proxy.server.ts";

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
});

test("Given the proxy repository is unavailable, When proxiedFetch runs, Then it falls back to a direct fetch instead of failing the lookup", async () => {
  let directCalls = 0;
  globalThis.fetch = (async () => {
    directCalls += 1;
    return new Response("direct-ok", { status: 200 });
  }) as typeof fetch;
  try {
    const response = await proxiedFetch(
      "https://www.youtube.com/watch?v=abc12345678",
      {},
      async () => {
        throw new ProxyRepositoryUnavailableError();
      },
    );
    assert.equal(response.status, 200);
    assert.equal(directCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Given a configured proxy fails, When proxiedFetch runs, Then it does not fetch direct", async () => {
  let directCalls = 0;
  globalThis.fetch = (async () => {
    directCalls += 1;
    return new Response("direct-ok", { status: 200 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      () =>
        proxiedFetch("https://www.youtube.com/watch?v=abc12345678", {}, async () => [
          {
            id: "p1",
            protocol: "http",
            run: async () => {
              throw new Error("proxy down");
            },
          } as never,
        ]),
      (error: unknown) => error instanceof ProxyRouteUnavailableError,
    );
    assert.equal(directCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Given no proxies are configured, When proxiedFetch runs, Then it goes direct without touching the repository", async () => {
  let directCalls = 0;
  globalThis.fetch = (async () => {
    directCalls += 1;
    return new Response("direct-ok", { status: 200 });
  }) as typeof fetch;
  try {
    const response = await proxiedFetch("https://www.youtube.com/watch?v=abc12345678", {}, async () => []);
    assert.equal(response.status, 200);
    assert.equal(directCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
