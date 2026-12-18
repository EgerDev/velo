import assert from "node:assert/strict";
import { test } from "node:test";
import { DownloadError } from "./download-error.ts";
import { saveViaBuilderThenHybrid } from "./save-escalate.ts";

test("save escalates a blocked builder error and skips hybrid for a rate limit", async () => {
  let hybrid = 0;
  const saved = await saveViaBuilderThenHybrid({
    runBuilder: async () => {
      throw new Error("HTTP Error 403: Forbidden");
    },
    runHybrid: async () => {
      hybrid += 1;
      return "file";
    },
  });
  assert.equal(saved, "file");
  assert.equal(hybrid, 1);

  await assert.rejects(
    () =>
      saveViaBuilderThenHybrid({
        runBuilder: async () => {
          throw new DownloadError("Too many downloads", "rate");
        },
        runHybrid: async () => {
          hybrid += 1;
          return "no";
        },
      }),
    (err: unknown) => err instanceof DownloadError && err.code === "rate",
  );
  assert.equal(hybrid, 1);
});

test("an aborted save does not start the hybrid race", async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(
    () =>
      saveViaBuilderThenHybrid({
        signal,
        runBuilder: async () => "builder",
        runHybrid: async () => "hybrid",
      }),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );
});


test("archival saves do not fall back to an unprocessed hybrid file", async () => {
  let hybrid = 0;
  await assert.rejects(
    () =>
      saveViaBuilderThenHybrid({
        allowHybrid: false,
        runBuilder: async () => {
          throw new Error("HTTP Error 403: Forbidden");
        },
        runHybrid: async () => {
          hybrid += 1;
          return "unprocessed";
        },
      }),
    /403|Forbidden/i,
  );
  assert.equal(hybrid, 0);
});
