/**
 * Preloaded into the process most TypeScript test files share. `process.exit()`
 * there would end every other file's tests too, and with code 0 the run would
 * pass having tested nothing. So it throws instead, naming the caller.
 */
process.exit = (code) => {
  throw new Error(
    `process.exit(${code ?? ""}) was called in the shared test process. Stub it, or give the file its own process with a "// test-isolation: process" line.`,
  );
};
