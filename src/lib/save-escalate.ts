import { classifyDownloadError, isUserAbort, shouldEscalateSave } from "./download-error.ts";

/**
 * Both Save entry points use this: try the builder pipe, then the hybrid race
 * when the builder error is one Save is allowed to escalate.
 */
export async function saveViaBuilderThenHybrid<T>(opts: {
  signal?: AbortSignal;
  allowHybrid?: boolean;
  runBuilder: () => Promise<T>;
  runHybrid: (builderErr: unknown) => Promise<T>;
}): Promise<T> {
  opts.signal?.throwIfAborted();
  try {
    return await opts.runBuilder();
  } catch (err) {
    if (isUserAbort(err, opts.signal)) throw err;
    if (!shouldEscalateSave(err) || opts.allowHybrid === false) throw classifyDownloadError(err);
    opts.signal?.throwIfAborted();
    return opts.runHybrid(err);
  }
}
