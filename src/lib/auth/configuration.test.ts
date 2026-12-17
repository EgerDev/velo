import assert from "node:assert/strict";
import { test } from "node:test";
import { appAuthConfigured, federatedOAuthConfigured } from "./configuration.ts";

test("a local password sign-in method counts as configured auth even without broker credentials", () => {
  assert.equal(appAuthConfigured({
    authDisabled: false,
    emailAndPasswordEnabled: true,
    grokClientId: undefined,
    grokClientSecret: undefined,
  }), true);
});

test("broker federation requires the whole credential pair", () => {
  assert.equal(federatedOAuthConfigured({ grokClientId: "id", grokClientSecret: "secret" }), true);
  assert.equal(federatedOAuthConfigured({ grokClientId: "id", grokClientSecret: undefined }), false);
  assert.equal(federatedOAuthConfigured({ grokClientId: undefined, grokClientSecret: "secret" }), false);
});

test("auth is configured when either usable method exists, and never when explicitly disabled", () => {
  assert.equal(appAuthConfigured({
    authDisabled: false,
    emailAndPasswordEnabled: false,
    grokClientId: "id",
    grokClientSecret: "secret",
  }), true);
  assert.equal(appAuthConfigured({
    authDisabled: false,
    emailAndPasswordEnabled: false,
    grokClientId: undefined,
    grokClientSecret: undefined,
  }), false);
  assert.equal(appAuthConfigured({
    authDisabled: true,
    emailAndPasswordEnabled: true,
    grokClientId: "id",
    grokClientSecret: "secret",
  }), false);
});
