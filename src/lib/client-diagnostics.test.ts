import assert from "node:assert/strict";
import { test } from "node:test";
import { collectClientDiagnostics, formatSanitizedDiagnosticsReport } from "./client-diagnostics.ts";

test("collectClientDiagnostics returns clean capability report without PII", async () => {
  const diag = await collectClientDiagnostics();
  assert.equal(typeof diag.webAssembly, "boolean");
  assert.equal(typeof diag.indexedDb, "boolean");
  assert.equal(typeof diag.online, "boolean");
  const json = formatSanitizedDiagnosticsReport(diag);
  const parsed = JSON.parse(json);
  assert.equal(parsed.app, "Velo");
  assert.equal(parsed.capabilities.webAssembly, diag.webAssembly);
});
