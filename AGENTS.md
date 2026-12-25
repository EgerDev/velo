# Velo

Run `npm run typecheck && npm run lint && npm test && npm run build` to verify changes.
While iterating, run only the test files you touched: `node scripts/run-ts-tests.mjs src/lib/foo.test.ts`.
Keep Grok PWA/branding chrome intact (hiding branding is a project setting, not a code change).
Most TypeScript test files share one process. A test file that changes process-wide state (env, globals, timers) and can't undo it needs a `// test-isolation: process` line.
