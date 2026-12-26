import { linkAbort } from "./abort-link.ts";
import { classifyDownloadError } from "./download-error.ts";
import type { HybridStep, StepHandler } from "./hybrid-net.ts";
import { validateMediaContainer } from "./media-name.ts";
import { isRetryable, withRetry } from "./retry.ts";

export function patchStep(steps: HybridStep[], id: string, patch: Partial<HybridStep>, emit?: StepHandler) {
  const step = steps.find((item) => item.id === id);
  if (!step) return;
  Object.assign(step, patch);
  emit?.(steps.map((item) => ({ ...item })));
}

function skipLosers(steps: HybridStep[], emit?: StepHandler) {
  for (const step of steps) {
    if (step.status === "pending" || step.status === "running") {
      step.status = "skip";
      step.detail = "another path won";
    }
  }
  emit?.(steps.map((item) => ({ ...item })));
}

export async function runAttempt<T>(
  steps: HybridStep[],
  emit: StepHandler | undefined,
  id: string,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T | null> {
  patchStep(steps, id, { status: "running", detail: undefined }, emit);
  try {
    if (signal?.aborted) {
      patchStep(steps, id, { status: "skip", detail: "another path won" }, emit);
      return null;
    }
    const value = await withRetry(fn, {
      attempts: 2,
      baseMs: 400,
      maxMs: 2000,
      retryOn: (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/timed out|timeout|aborted/i.test(msg)) return false;
        return isRetryable(err);
      },
      onRetry: (attempt, err, waitMs) => {
        const why = err instanceof Error ? err.message : "failed";
        patchStep(
          steps,
          id,
          { status: "running", detail: `retry ${attempt + 1}/3 in ${waitMs}ms · ${why}` },
          emit,
        );
      },
    });
    if (signal?.aborted) {
      patchStep(steps, id, { status: "skip", detail: "another path won" }, emit);
      return null;
    }
    patchStep(steps, id, { status: "ok", detail: "ok" }, emit);
    return value;
  } catch (err) {
    if (signal?.aborted) {
      patchStep(steps, id, { status: "skip", detail: "another path won" }, emit);
      return null;
    }
    patchStep(
      steps,
      id,
      { status: "fail", detail: err instanceof Error ? err.message : "Failed" },
      emit,
    );
    return null;
  }
}

function raceFirstBlob(
  steps: HybridStep[],
  emit: StepHandler | undefined,
  attempts: { id: string; run: (signal: AbortSignal) => Promise<Blob> }[],
  parent?: AbortSignal,
): Promise<Blob> {
  const abort = new AbortController();
  const detach = linkAbort(parent, abort);
  return new Promise<Blob>((resolve, reject) => {
    let open = attempts.length;
    let winner = false;
    if (abort.signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    abort.signal.addEventListener(
      "abort",
      () => {
        if (!winner) reject(new Error("aborted"));
      },
      { once: true },
    );
    for (const attempt of attempts) {
      void runAttempt(steps, emit, attempt.id, () => attempt.run(abort.signal), abort.signal).then((blob) => {
        if (blob && !winner) {
          winner = true;
          abort.abort();
          skipLosers(steps, emit);
          resolve(blob);
          return;
        }
        open -= 1;
        if (open === 0 && !winner) {
          if (parent?.aborted) {
            reject(new Error("aborted"));
            return;
          }
          const failed = steps
            .filter((step) => step.status === "fail")
            .map((step) => `${step.label}: ${step.detail ?? "failed"}`);
          reject(classifyDownloadError(failed.slice(0, 4).join(" · ") || "Every hybrid path failed.", failed));
        }
      });
    }
  }).finally(detach);
}

/** The first route to deliver the right container wins. */
export function raceMedia(...[steps, emit, attempts, signal]: Parameters<typeof raceFirstBlob>): Promise<Blob> {
  return raceFirstBlob(steps, emit, attempts.map(({ id, run }) => ({
    id,
    run: async (raceSignal) => validateMediaContainer(await run(raceSignal)),
  })), signal);
}
