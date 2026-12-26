import { describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { SignJWT, exportJWK, type JWK } from "jose";
import {
  gateIdentityFromHeaders,
  gateKeyResolver,
  sessionBoundToGateIdentity,
  verifyGateIdentityToken,
  type GateJwks,
} from "./gate-identity.server.ts";
import { gateIdentitySessions } from "./gate-session.server.ts";

const ISSUER = "https://gate.app-builder-testing.com";
const AUDIENCE = "app:proj-123";

type TestKey = { privateKey: KeyObject; jwk: JWK; kid: string };

async function makeKey(kid: string): Promise<TestKey> {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = await exportJWK(publicKey);
  return {
    privateKey,
    kid,
    jwk: { ...jwk, alg: "EdDSA", use: "sig", kid },
  };
}

type SignOptions = {
  issuer?: string;
  audience?: string;
  expiresIn?: number;
  issuedAt?: number;
  omitExp?: boolean;
};

async function signToken(
  key: TestKey,
  claims: Record<string, unknown>,
  options: SignOptions = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt(options.issuedAt ?? now);
  if (!options.omitExp) {
    jwt.setExpirationTime((options.issuedAt ?? now) + (options.expiresIn ?? 300));
  }
  return jwt.sign(key.privateKey);
}

function staticJwks(keys: JWK[]): {
  fetchImpl: (url: string) => Promise<GateJwks | null>;
  calls: () => number;
} {
  let count = 0;
  return {
    fetchImpl: async () => {
      count += 1;
      return { keys };
    },
    calls: () => count,
  };
}

let urlCounter = 0;
function uniqueUrl(): string {
  urlCounter += 1;
  return `https://test-${urlCounter}.invalid/__gate/identity-key`;
}

describe("verifyGateIdentityToken", () => {
  it("returns the identity for a valid token", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key, {
      sub: "user-1",
      email: "viewer@example.com",
      name: "Viewer",
      team_id: "team-9",
      jti: "j1",
    });
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.deepEqual(identity, {
      sub: "user-1",
      email: "viewer@example.com",
      name: "Viewer",
      teamId: "team-9",
      emailVerified: false,
    });
  });

  it("sets emailVerified only when email_verified is boolean true", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key, {
      sub: "user-3",
      email: "viewer@example.com",
      email_verified: true,
      jti: "j3",
    });
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(identity?.emailVerified, true);
    const stamped = await signToken(key, {
      sub: "user-4",
      email: "viewer@example.com",
      email_verified: "true",
      jti: "j4",
    });
    const unverified = await verifyGateIdentityToken(stamped, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(unverified?.emailVerified, false);
  });

  it("omits optional claims as nulls", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key, { sub: "user-2", jti: "j2" });
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.deepEqual(identity, {
      sub: "user-2",
      email: null,
      name: null,
      teamId: null,
      emailVerified: false,
    });
  });

  it("rejects a wrong audience", async () => {
    const key = await makeKey("k1");
    const token = await signToken(
      key,
      { sub: "user-1" },
      { audience: "app:other-project" },
    );
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(identity, null);
  });

  it("rejects a wrong issuer", async () => {
    const key = await makeKey("k1");
    const token = await signToken(
      key,
      { sub: "user-1" },
      { issuer: "https://evil.example.com" },
    );
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(identity, null);
  });

  it("rejects an expired token", async () => {
    const key = await makeKey("k1");
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = await signToken(
      key,
      { sub: "user-1" },
      { issuedAt: past, expiresIn: 300 },
    );
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(identity, null);
  });

  it("rejects a token without exp", async () => {
    const key = await makeKey("k1");
    const token = await signToken(key, { sub: "user-1" }, { omitExp: true });
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([key.jwk]).fetchImpl),
    });
    assert.equal(identity, null);
  });

  it("rejects a token signed by a different key with the same kid", async () => {
    const trusted = await makeKey("k1");
    const attacker = await makeKey("k1");
    const token = await signToken(attacker, { sub: "user-1" });
    const identity = await verifyGateIdentityToken(token, {
      issuer: ISSUER,
      audience: AUDIENCE,
      getKey: gateKeyResolver(uniqueUrl(), staticJwks([trusted.jwk]).fetchImpl),
    });
    assert.equal(identity, null);
  });

  it("shares a cold outage across resolvers and recovers on the next request", async () => {
    const key = await makeKey("recover");
    const url = uniqueUrl();
    let attempts = 0;
    const fetchImpl = async () => (++attempts === 1 ? null : { keys: [key.jwk] });
    const resolve = () => gateKeyResolver(url, fetchImpl)({ alg: "EdDSA", kid: key.kid }, {
      payload: "", signature: "",
    });
    const failed = await Promise.allSettled(Array.from({ length: 10 }, resolve));
    assert.ok(failed.every((result) => result.status === "rejected"));
    assert.equal(attempts, 1);
    await resolve();
    await resolve();
    assert.equal(attempts, 2);
  });

  it("refetches the JWKS when the kid rotates", async () => {
    const oldKey = await makeKey("k-old");
    const newKey = await makeKey("k-new");
    const url = uniqueUrl();
    let calls = 0;
    let published: JWK[] = [oldKey.jwk];
    const fetchImpl = async (): Promise<GateJwks> => {
      calls += 1;
      return { keys: published };
    };
    const getKey = gateKeyResolver(url, fetchImpl);

    const first = await verifyGateIdentityToken(
      await signToken(oldKey, { sub: "user-1" }),
      { issuer: ISSUER, audience: AUDIENCE, getKey },
    );
    assert.equal(first?.sub, "user-1");
    assert.equal(calls, 1);

    published = [newKey.jwk];
    const second = await verifyGateIdentityToken(
      await signToken(newKey, { sub: "user-1" }),
      { issuer: ISSUER, audience: AUDIENCE, getKey },
    );
    assert.equal(second?.sub, "user-1");
    assert.equal(calls, 2);
  });
});

function setGateTestEnv(t: TestContext, project?: string, origin?: string) {
  for (const [key, value] of Object.entries({ GROK_PROJECT_ID: project, GROK_GATE_ORIGIN: origin })) {
    const prior = process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe("gateIdentityFromHeaders", () => {
  it("verifies the header token end to end and fails closed without it", async (t) => {
    const key = await makeKey("k1");
    const { fetchImpl } = staticJwks([key.jwk]);
    setGateTestEnv(t, "proj-123", ISSUER);
    const token = await signToken(key, {
      sub: "user-1",
      email: "viewer@example.com",
    });
    const withToken = await gateIdentityFromHeaders(
      new Headers({ "x-grok-identity": token }),
      fetchImpl,
    );
    assert.equal(withToken?.sub, "user-1");

    const withoutToken = await gateIdentityFromHeaders(
      new Headers(),
      fetchImpl,
    );
    assert.equal(withoutToken, null);
  });

  it("activates on a deployed-shaped request without GROK_GATE_ORIGIN", async (t) => {
    const key = await makeKey("k-deployed");
    const fetchedFrom: string[] = [];
    const fetchImpl = async (url: string): Promise<GateJwks> => {
      fetchedFrom.push(url);
      return { keys: [key.jwk] };
    };
    setGateTestEnv(t, "proj-123");
    const token = await signToken(key, {
      sub: "user-1",
      email: "viewer@example.com",
    });
    const identity = await gateIdentityFromHeaders(
      new Headers({
        host: "my-app.app-builder-testing.com",
        "x-grok-identity": token,
      }),
      fetchImpl,
    );
    assert.equal(identity?.sub, "user-1");
    assert.equal(
      fetchedFrom[0],
      "https://gate.app-builder-testing.com/__gate/identity-key",
    );
  });

  it("fails closed when GROK_PROJECT_ID is unset", async (t) => {
    const key = await makeKey("k1");
    const { fetchImpl } = staticJwks([key.jwk]);
    setGateTestEnv(t, undefined, ISSUER);
    const token = await signToken(key, { sub: "user-1" });
    const identity = await gateIdentityFromHeaders(
      new Headers({ "x-grok-identity": token }),
      fetchImpl,
    );
    assert.equal(identity, null);
  });
});

describe("sessionBoundToGateIdentity", () => {
  const provider = "grok-gate";

  it("keeps the session when it is bound to the same gate sub", () => {
    assert.equal(
      sessionBoundToGateIdentity(
        [
          { providerId: "google", accountId: "g-1" },
          { providerId: provider, accountId: "user-1" },
        ],
        "user-1",
        provider,
      ),
      true,
    );
  });

  it("rotates when the session belongs to a different gate sub", () => {
    assert.equal(
      sessionBoundToGateIdentity(
        [{ providerId: provider, accountId: "user-1" }],
        "user-2",
        provider,
      ),
      false,
    );
  });

  it("rotates when the session user has no gate-bound account", () => {
    assert.equal(
      sessionBoundToGateIdentity(
        [{ providerId: "google", accountId: "user-1" }],
        "user-1",
        provider,
      ),
      false,
    );
    assert.equal(sessionBoundToGateIdentity([], "user-1", provider), false);
  });
});

describe("gateIdentitySessions /get-session before-hook", () => {
  it("marks a verified platform session for the sign-out check", async (t) => {
    const key = await makeKey("platform-session");
    const issuer = "https://platform.invalid";
    const token = await signToken(key, { sub: "viewer" }, { issuer });
    setGateTestEnv(t, "proj-123", issuer);
    t.mock.method(globalThis, "fetch", async () => Response.json({ keys: [key.jwk] }));
    const hook = gateIdentitySessions().hooks.before[0];
    const input = {
      path: "/get-session",
      method: "GET",
      returnHeaders: true,
      headers: new Headers({ "x-grok-identity": token, cookie: "session_token=fixture" }),
      context: {
        authCookies: { sessionToken: { name: "session_token" } },
        session: { session: {}, user: { id: "local-viewer" } },
        internalAdapter: {
          findAccounts: async () => [{ providerId: "grok-gate", accountId: "viewer" }],
        },
      },
    };
    const result = (await hook.handler(
      input as unknown as Parameters<typeof hook.handler>[0],
    )) as unknown as { headers: Headers };
    assert.equal(result.headers.get("x-velo-auth-source"), "gate");
  });

  it("fails closed when the gate header is present but unverifiable", async (t) => {
    // Unrecognized host + no GROK_GATE_ORIGIN → resolveGateEndpoints yields
    // null, so verification fails deterministically without any network I/O.
    setGateTestEnv(t, "proj-123");
    const sessionTokenName = "better-auth.session_token";
    const sessionDataName = "better-auth.session_data";
    const responseHeaders = new Headers();
    const hook = gateIdentitySessions().hooks.before[0];
    const input = {
      path: "/get-session",
      method: "GET",
      headers: new Headers({
        host: "kiosk.internal",
        "x-grok-identity": "present-but-unverifiable",
        cookie:
          `${sessionTokenName}=viewer-a-token.sig; ` +
          `${sessionDataName}=viewer-a-cache`,
        authorization: "Bearer viewer-a-bearer",
      }),
      // Only what the fail-closed path touches; the hook never reaches the
      // adapter/OAuth machinery when verification fails.
      context: {
        authCookies: {
          sessionToken: {
            name: sessionTokenName,
            attributes: { path: "/", secure: false },
          },
          sessionData: {
            name: sessionDataName,
            attributes: { path: "/", secure: false },
          },
        },
        responseHeaders,
      },
    };
    // Exercise both cookie writers inside a real TanStack request scope.
    const { createServerEntry, getResponseHeaders } = await import("@tanstack/react-start/server");
    let result: { context: { headers: Headers } } | undefined;
    const entry = createServerEntry({
      async fetch() {
        result = (await hook.handler(
          input as unknown as Parameters<typeof hook.handler>[0],
        )) as typeof result;
        return Response.json(getResponseHeaders().getSetCookie());
      },
    });
    const response = await entry.fetch(new Request("https://kiosk.internal/get-session"));
    assert.equal(response.status, 200);
    const startCookies: string[] = await response.json();

    // Regression: a bare `return` (undefined) performed no context merge, so
    // /get-session resolved viewer A's ambient cookie for viewer B.
    assert.ok(
      result?.context?.headers,
      "hook must fail closed with a context merge, not fall through",
    );
    const forwardedCookie = result.context.headers.get("cookie") ?? "";
    assert.ok(!forwardedCookie.includes(`${sessionTokenName}=`));
    assert.ok(!forwardedCookie.includes(`${sessionDataName}=`));
    assert.equal(result.context.headers.get("authorization"), null);

    // And the browser's copies are expired so they don't come back.
    for (const cookies of [startCookies, responseHeaders.getSetCookie()]) {
      for (const name of [sessionTokenName, sessionDataName]) {
        assert.ok(cookies.some((c) => c.startsWith(`${name}=`) && c.includes("Max-Age=0")), name);
      }
    }
  });
});
