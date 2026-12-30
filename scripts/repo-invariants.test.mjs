import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { unzipSync } from "fflate";
import { veloExtensionAssets } from "./package-velo-extension.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function read(rel) {
  return readFileSync(join(ROOT, rel), "utf8");
}

/**
 * Index just past the bracket matching the one opened at `openIndex`
 * (`(`, `[` or `{`), or -1 when unbalanced. Skips strings, template
 * literals (including `${}` nesting), line and block comments so brackets
 * inside them cannot end the match early.
 */
function matchBracketEnd(source, openIndex) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const open = source[openIndex];
  const close = pairs[open];
  if (!close) return -1;
  let depth = 0;
  let quote = null;
  let i = openIndex;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (quote === "`" && ch === "$" && source[i + 1] === "{") {
        const end = matchBracketEnd(source, i + 1);
        if (end === -1) return -1;
        i = end;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1;
}

/** Text inside the bracket pair opened at `openIndex`, or null. */
function bracketedText(source, openIndex) {
  const end = matchBracketEnd(source, openIndex);
  return end === -1 ? null : source.slice(openIndex + 1, end - 1);
}

/**
 * JSON.parse for JSONC documents (tsconfig.json allows // and /* *\/ comments
 * and trailing commas). Strings are respected so "//" inside a value survives.
 */
function parseJsonc(text) {
  let out = "";
  let i = 0;
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      i += 1;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      if (ch === "\n") out += ch;
      i += 1;
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === "\\" && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === "}" || text[j] === "]") {
        i += 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return JSON.parse(out);
}

/**
 * Every `createServerFn(...)` declaration in `source` must chain
 * `.middleware([authMiddleware])` before `.handler(...)`. Returns a list of
 * human-readable violations (empty when the contract holds).
 */
export function serverFnAuthViolations(source) {
  const violations = [];
  const starts = [...source.matchAll(/\bcreateServerFn\s*\(/g)].map((m) => m.index);
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : source.length;
    const chunk = source.slice(start, end);
    const handlerAt = chunk.search(/\.handler\s*\(/);
    const chain = handlerAt === -1 ? chunk : chunk.slice(0, handlerAt);
    let guarded = false;
    for (const mw of chain.matchAll(/\.middleware\s*\(/g)) {
      const args = bracketedText(chain, mw.index + mw[0].length - 1);
      if (args !== null && /\bauthMiddleware\b/.test(args)) {
        guarded = true;
        break;
      }
    }
    if (!guarded) {
      const line = source.slice(0, start).split("\n").length;
      violations.push(
        `createServerFn at line ${line} has no .middleware([authMiddleware]) before .handler(...)`,
      );
    }
  }
  return violations;
}

/**
 * Zod object-shape constructors (`.object(`, `.extend(`, `.merge(`,
 * `.strictObject(`, `.looseObject(`) in `source` must not declare a
 * client-supplied `userId` field — tenant identity comes from
 * `context.userId`, never the request payload.
 */
export function clientUserIdSchemaViolations(source) {
  const violations = [];
  const shapeCall = /\.(?:object|extend|merge|strictObject|looseObject)\s*\(/g;
  for (const m of source.matchAll(shapeCall)) {
    const args = bracketedText(source, m.index + m[0].length - 1);
    if (args === null) continue;
    if (/(^|[^\w$])userId\s*:|["'`]userId["'`]\s*:/.test(args)) {
      const line = source.slice(0, m.index).split("\n").length;
      violations.push(
        `input schema at line ${line} accepts a client-supplied userId field`,
      );
    }
  }
  return violations;
}

/**
 * Every `sql`...`` template in `source` that touches `youtube_vault` must
 * scope by `context.userId`.
 */
export function vaultTenantViolations(source) {
  const violations = [];
  const sqlTemplate = /\bsql(?:<[^`]*>)?\s*`([^`]*)`/g;
  for (const m of source.matchAll(sqlTemplate)) {
    const template = m[1];
    if (!template.includes("youtube_vault")) continue;
    if (!template.includes("context.userId")) {
      const line = source.slice(0, m.index).split("\n").length;
      violations.push(
        `SQL touching youtube_vault at line ${line} is not scoped by context.userId`,
      );
    }
  }
  return violations;
}

/**
 * API route abuse-control contract for one route source: every route must
 * call `downloadQuotaResponse` or `metadataBackstopResponse`, and a route that
 * charges via `downloadQuotaResponse` must also be able to `downloadQuotaRefund`.
 */
export function apiRouteQuotaViolations(source, filename = "<route>") {
  const violations = [];
  const calls = (name) => new RegExp(`\\b${name}\\s*\\(`).test(source);
  if (!calls("downloadQuotaResponse") && !calls("metadataBackstopResponse")) {
    violations.push(
      `${filename}: no downloadQuotaResponse()/metadataBackstopResponse() abuse-control call`,
    );
  }
  if (calls("downloadQuotaResponse") && !calls("downloadQuotaRefund")) {
    violations.push(
      `${filename}: calls downloadQuotaResponse() without a matching downloadQuotaRefund()`,
    );
  }
  return violations;
}

/**
 * Server functions use `.validator(` uniformly — `.inputValidator(` is not part
 * of the convention. Only fires in files that actually declare a createServerFn.
 */
export function inputValidatorViolations(source, filename = "<source>") {
  if (!source.includes("createServerFn")) return [];
  const violations = [];
  for (const m of source.matchAll(/\.inputValidator\s*\(/g)) {
    const line = source.slice(0, m.index).split("\n").length;
    violations.push(`${filename}: .inputValidator() at line ${line} — use .validator()`);
  }
  return violations;
}

/**
 * The metadata backstop is async (durable shared store), so a route that calls
 * it without `await` would treat the Promise as truthy and 429 every request.
 * Enforces the call site shape, not just the call name.
 */
export function awaitedMetadataBackstopViolations(source, filename = "<route>") {
  const violations = [];
  for (const m of source.matchAll(/(?<!await\s+)\bmetadataBackstopResponse\s*\(/g)) {
    const line = source.slice(0, m.index).split("\n").length;
    violations.push(
      `${filename}: metadataBackstopResponse() at line ${line} — the store is async, await it`,
    );
  }
  return violations;
}

/**
 * App migrations must not add foreign keys to the `"user"` table: the preview
 * dev-user (`DEV_USER_ID = "dev-user"`) has no row there, so the constraint
 * fails on insert. 0001_auth.sql owns the auth schema and is exempt.
 */
export function appMigrationUserFkViolations(sql, filename = "<migration>") {
  const violations = [];
  const seen = new Set();
  const patterns = [
    /\breferences\s+(?:(?:"[^"]+"|[\w$]+)\s*\.\s*)?"user"/gi,
    /\breferences\s+(?:(?:"[^"]+"|[\w$]+)\s*\.\s*)?user\s*\(/gi,
  ];
  for (const re of patterns) {
    for (const m of sql.matchAll(re)) {
      if (seen.has(m.index)) continue;
      seen.add(m.index);
      const line = sql.slice(0, m.index).split("\n").length;
      violations.push(
        `${filename}: line ${line} adds a foreign key to the "user" table — preview's dev-user has no row in "user"`,
      );
    }
  }
  return violations;
}

/**
 * API route responses must never leak stack traces — handlers return fixed
 * safe messages or redacted codes, so `.stack` must not be referenced.
 */
export function apiRouteStackLeakViolations(source, filename = "<route>") {
  const violations = [];
  for (const m of source.matchAll(/\.stack\b/g)) {
    const line = source.slice(0, m.index).split("\n").length;
    violations.push(
      `${filename}: .stack reference at line ${line} — never leak stack traces in API responses`,
    );
  }
  return violations;
}

/** Recursively list files under `dir` as sorted posix-style relative paths. */
function listTree(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTree(full, base));
    else if (entry.isFile()) out.push(full.slice(base.length + 1).split(sep).join("/"));
  }
  return out.sort();
}

/** Sorted top-level migration file names — migrations/*.sql only (the
 * migrations/auth/ schema is applied by Better Auth, not the migration chain,
 * matching the non-recursive glob in src/lib/db.ts). */
function migrationFiles() {
  return readdirSync(join(ROOT, "migrations"), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".sql"))
    .map((d) => d.name)
    .sort();
}

/**
 * src/lib-relative paths of non-test .ts modules declaring both createServerFn
 * and authMiddleware — the set the auth contract guards, discovered so future
 * authenticated server-fn modules are covered automatically.
 */
function discoverAuthServerFnModules() {
  return listTree(join(ROOT, "src", "lib"))
    .filter((rel) => rel.endsWith(".ts") && !rel.endsWith(".test.ts"))
    .filter((rel) => {
      const src = read(`src/lib/${rel}`);
      return src.includes("createServerFn") && src.includes("authMiddleware");
    });
}

test("router contract: named getRouter, error boundary, no app/ dir", () => {
  const src = read("src/router.tsx");
  assert.match(src, /export\s+function\s+getRouter\s*\(/, "src/router.tsx must export a named getRouter()");
  assert.match(src, /defaultErrorComponent\s*:/, "router must configure defaultErrorComponent");
  assert.doesNotMatch(src, /export\s+default/, "src/router.tsx must not default-export a router");
  assert.equal(existsSync(join(ROOT, "app")), false, "a root app/ directory must not exist");
  assert.equal(existsSync(join(ROOT, "src", "app")), false, "a src/app directory must not exist");

  const err = read("src/lib/error-component.tsx");
  assert.match(err, /AppErrorComponent/, "error-component.tsx must export AppErrorComponent");
  assert.match(
    err,
    /AppErrorComponent\s*\(\s*\{[^}]*\berror\b/,
    "AppErrorComponent must receive the error prop",
  );
  assert.match(err, /\.message\b/, "AppErrorComponent must render a message derived from error.message");
});

test("root shell contract: providers, no og/twitter meta, no auth popup route", () => {
  const root = read("src/routes/__root.tsx");
  assert.ok(root.includes("<AuthProvider>"), "__root.tsx must mount <AuthProvider>");
  assert.ok(root.includes("<PreviewHostBridge"), "__root.tsx must mount <PreviewHostBridge />");
  assert.doesNotMatch(
    root,
    /\b(?:og|twitter):/,
    "__root.tsx must not hardcode og:*/twitter:* meta — the PWA injector owns them",
  );
  assert.ok(
    !root.includes("grok-app-builder/extensions.js") && !root.includes("extensions.js"),
    "__root.tsx must not hardcode the grok-app-builder/extensions.js injector",
  );
  assert.equal(
    existsSync(join(ROOT, "src", "routes", "auth", "popup.tsx")),
    false,
    "src/routes/auth/popup.tsx must not exist — /auth/popup is served by the vite plugin",
  );
});

test("styles contract: tailwind import, pointer cursor, no branding hiding", () => {
  const css = read("src/styles.css");
  assert.ok(
    css.trimStart().startsWith('@import "tailwindcss";'),
    "src/styles.css must start with @import \"tailwindcss\";",
  );
  const pointerRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) =>
    /cursor:\s*pointer/.test(m[2]),
  );
  assert.ok(
    pointerRules.some((m) => /\bbutton\b/.test(m[1])),
    "styles.css must set cursor: pointer on button",
  );
  assert.ok(
    pointerRules.some((m) => /\[role="button"\]/.test(m[1])),
    "styles.css must set cursor: pointer on [role=\"button\"]",
  );
  assert.doesNotMatch(
    css,
    /\bgrok\b|grok-app-builder|extensions\.js/i,
    "styles.css must not hide or target Grok branding chrome",
  );
});

test("vite/tsconfig contract: preview ports, plugins, nitro gate, strict TS", () => {
  const vite = read("vite.config.ts");
  for (const needle of [
    'host: "0.0.0.0"',
    "port: 8080",
    "strictPort: true",
    'host: "127.0.0.1"',
    "port: 8081",
    "grokPwaPlugin()",
    "appEnvPlugin()",
    "authPopupPlugin()",
    'preset: "vercel"',
    'serverDir: "./server"',
  ]) {
    assert.ok(vite.includes(needle), `vite.config.ts must contain ${needle}`);
  }
  assert.match(
    vite,
    /command === "build" \|\| isPreview[\s\S]{0,500}?nitro\(\{[\s\S]{0,500}?preset: "vercel"[\s\S]{0,500}?serverDir: "\.\/server"/,
    "nitro({ preset: \"vercel\", serverDir: \"./server\" }) must be gated on command === \"build\" || isPreview",
  );
  assert.ok(
    !vite.includes("vite-tanstack-config"),
    "vite.config.ts must not import the vendored vite-tanstack-config preset",
  );

  const tsconfig = parseJsonc(read("tsconfig.json"));
  assert.equal(tsconfig.compilerOptions?.strict, true, "tsconfig.json must keep strict: true");
  const alias = tsconfig.compilerOptions?.paths?.["@/*"];
  assert.ok(
    Array.isArray(alias) && alias.includes("./src/*"),
    "tsconfig.json must keep the @/* -> ./src/* path mapping",
  );
});

test("startup contract: executable probe script via npm run dev, no secrets", () => {
  const sh = read("startup.sh");
  const mode = statSync(join(ROOT, "startup.sh")).mode;
  assert.notEqual(mode & 0o111, 0, "startup.sh must have the executable bit set");
  assert.ok(sh.includes("http://127.0.0.1:8080/"), "startup.sh must probe http://127.0.0.1:8080/");
  assert.ok(sh.includes("npm run dev"), "startup.sh must start the app via npm run dev");
  assert.ok(
    !/(?:^|[\s;&|])(?:npx\s+)?vite\s+(?:dev|build|preview|serve)\b/m.test(sh),
    "startup.sh must not invoke bare vite / npx vite — npm run dev wraps it",
  );
  assert.match(sh, /&\s*$/m, "startup.sh must background the dev server with &");
  for (const secret of ["DATABASE_URL", "BETTER_AUTH_SECRET", "XAI_API_KEY", "VELO_VAULT_KEY"]) {
    assert.ok(
      !new RegExp(`(?:^|\\s)(?:export\\s+)?${secret}\\s*=`).test(sh),
      `startup.sh must not hardcode a ${secret}= assignment`,
    );
  }

  const pkg = JSON.parse(read("package.json"));
  for (const script of ["dev", "build", "preview"]) {
    assert.ok(
      typeof pkg.scripts?.[script] === "string" && pkg.scripts[script].includes("with-app-env.mjs"),
      `package.json script "${script}" must route through scripts/with-app-env.mjs`,
    );
  }
});

test("platform chrome contract: protected files exist, server/ stays isolated", () => {
  for (const rel of [
    "public/__grok/icon-180.png",
    "server/middleware/grok-pwa.ts",
    "scripts/grok-pwa-plugin.mjs",
    "scripts/grok-pwa-shared.mjs",
  ]) {
    assert.ok(existsSync(join(ROOT, rel)), `protected platform file missing: ${rel}`);
  }
  assert.deepEqual(
    listTree(join(ROOT, "server")),
    ["middleware/grok-pwa.ts", "virtual-grok-og-identity.d.ts"],
    "server/ must contain only platform middleware — app API routes belong in src/routes/api/",
  );
});

test("secret hygiene: .env ignored and absent from repo root", () => {
  assert.ok(read(".gitignore").includes(".env*"), ".gitignore must contain .env*");
  const envFiles = readdirSync(ROOT).filter((name) => name === ".env" || name.startsWith(".env."));
  assert.deepEqual(envFiles, [], "no .env or .env.* file may exist in the repo root");
});

test("server-fn auth contract: authMiddleware + no client userId + tenant scoping", () => {
  const discovered = discoverAuthServerFnModules();
  for (const core of ["vault.ts", "user-proxy.ts", "tool-updates.ts", "session-isolation.ts"]) {
    assert.ok(
      discovered.includes(core),
      `src/lib/${core} must be discovered as an authMiddleware server-fn module`,
    );
  }
  for (const rel of discovered) {
    const src = read(`src/lib/${rel}`);
    assert.deepEqual(
      serverFnAuthViolations(src),
      [],
      `src/lib/${rel}: every createServerFn must chain .middleware([authMiddleware])`,
    );
    assert.deepEqual(
      clientUserIdSchemaViolations(src),
      [],
      `src/lib/${rel}: input schemas must not accept a client-supplied userId`,
    );
  }
  assert.deepEqual(
    vaultTenantViolations(read("src/lib/vault.ts")),
    [],
    "every youtube_vault query in src/lib/vault.ts must scope by context.userId",
  );
});

test("public metadata and download routes fail closed on a missing caller", () => {
  const budget = read("src/lib/resolve-video.ts");
  assert.match(budget, /assertMetadataBudget\(\s*data\.ids\.length\s*\)/);
  assert.match(budget, /assertSameSite\(/);
  assert.doesNotMatch(budget, /catch\s*\{[^}]*\breturn\b/);
  for (const name of [
    "download.ts",
    "media.ts",
    "ytdlp.ts",
    "builder.ts",
    "bypass.ts",
    "relay.ts",
    "unlock.ts",
    "captions.ts",
    "feed.ts",
  ]) {
    assert.match(
      read(`src/routes/api/${name}`),
      /crossSiteResponse\(/,
      `${name} must reject scripted sibling requests`,
    );
  }
  assert.match(read("src/lib/vault.ts"), /requireFetchMetadata:\s*true/);
});

test("server-fn validator convention: .validator( only, never .inputValidator(", () => {
  const offenders = [];
  for (const rel of listTree(join(ROOT, "src")).filter(
    (r) => (r.endsWith(".ts") || r.endsWith(".tsx")) && !r.endsWith(".test.ts"),
  )) {
    offenders.push(...inputValidatorViolations(read(`src/${rel}`), rel));
  }
  assert.deepEqual(offenders, [], "server functions must use .validator(), not .inputValidator()");
});

test("api route abuse-control contract: quota/backstop on every route", () => {
  const apiDir = join(ROOT, "src", "routes", "api");
  const routes = readdirSync(apiDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".ts"))
    .map((d) => d.name)
    .sort();
  assert.ok(routes.length > 0, "src/routes/api/ must contain route files");
  for (const name of routes) {
    if (name === "health.ts") continue;
    const src = read(`src/routes/api/${name}`);
    assert.deepEqual(
      apiRouteQuotaViolations(src, name),
      [],
      `src/routes/api/${name} violates the download-quota/metadata-backstop contract`,
    );
    assert.deepEqual(
      awaitedMetadataBackstopViolations(src, name),
      [],
      `src/routes/api/${name} must await metadataBackstopResponse()`,
    );
  }
});

test("api route hygiene: no .stack references (leak guard)", () => {
  const offenders = [];
  for (const rel of listTree(join(ROOT, "src", "routes", "api")).filter((r) =>
    r.endsWith(".ts"),
  )) {
    offenders.push(...apiRouteStackLeakViolations(read(`src/routes/api/${rel}`), rel));
  }
  assert.deepEqual(offenders, [], "API routes must never reference .stack — return fixed safe messages");
});

test("migration contract: app migrations never FK to the \"user\" table", () => {
  const files = migrationFiles();
  assert.ok(files.length > 0, "migrations/ must contain .sql files");
  for (const name of files) {
    if (name === "0001_auth.sql") continue; // the auth schema owns the "user" table
    const sql = readFileSync(join(ROOT, "migrations", name), "utf8");
    assert.deepEqual(
      appMigrationUserFkViolations(sql, name),
      [],
      `${name} must not add a foreign key to the "user" table`,
    );
  }
});

test("migration chain applies cleanly on in-memory PGLite", async () => {
  const files = migrationFiles();
  assert.ok(files.length > 0, "migrations/ must contain .sql files");
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  try {
    await pg.waitReady;
    for (const name of files) {
      await pg.exec(readFileSync(join(ROOT, "migrations", name), "utf8"));
    }
  } finally {
    await pg.close();
  }
});

function sourceFilesFor(...parts) {
  return listTree(join(ROOT, ...parts)).map((rel) => rel.split(sep).join("/"));
}

function assertPackagedExtension(assets, { sourceParts, publicName, requiredFiles }) {
  const sourceDir = join(ROOT, ...sourceParts);
  const sourceFiles = sourceFilesFor(...sourceParts);
  const zipBytes = assets.get(`extensions/${publicName}.zip`);
  assert.ok(zipBytes, `extensions/${publicName}.zip must be generated`);
  const archive = unzipSync(zipBytes);
  for (const rel of requiredFiles) assert.ok(sourceFiles.includes(rel), `${publicName} source must include ${rel}`);
  assert.deepEqual(Object.keys(archive).sort(), sourceFiles.map((rel) => `${publicName}/${rel}`).sort());
  for (const rel of sourceFiles) {
    const expected = readFileSync(join(sourceDir, rel));
    assert.deepEqual(Buffer.from(assets.get(`extensions/${publicName}/${rel}`)), expected, rel);
    assert.deepEqual(Buffer.from(archive[`${publicName}/${rel}`]), expected, rel);
  }
  return sourceFiles;
}

test("the session extension ZIP and unpacked distribution are generated from the same source", () => {
  const assets = veloExtensionAssets(ROOT);
  assertPackagedExtension(assets, {
    sourceParts: ["extensions", "velo-session"],
    publicName: "velo-session",
    requiredFiles: ["manifest.json", "content.js"],
  });
});

test("the full extension ZIP is generated from extension/ with browser entry points intact", () => {
  const assets = veloExtensionAssets(ROOT);
  assertPackagedExtension(assets, {
    sourceParts: ["extension"],
    publicName: "velo-full",
    requiredFiles: ["manifest.json", "content.js", "background.js", "popup.html"],
  });
});

test("extension packaging emits exactly the two public extension distributions", () => {
  const assets = veloExtensionAssets(ROOT);
  const sessionFiles = sourceFilesFor("extensions", "velo-session");
  const fullFiles = sourceFilesFor("extension");
  const expected = [
    ...sessionFiles.map((rel) => `extensions/velo-session/${rel}`),
    "extensions/velo-session.zip",
    ...fullFiles.map((rel) => `extensions/velo-full/${rel}`),
    "extensions/velo-full.zip",
  ].sort();
  assert.deepEqual([...assets.keys()].sort(), expected);
});

test("the session guide exposes both the session add-on and full capture extension downloads", () => {
  const guide = read("src/components/session-guide.tsx");
  assert.match(guide, /\/extensions\/velo-session\.zip/);
  assert.match(guide, /\/extensions\/velo-full\.zip/);
  assert.match(guide, /Download Velo Capture Extension/);
});

test("invariant helpers self-test on synthetic snippets", () => {
  // serverFnAuthViolations
  assert.deepEqual(
    serverFnAuthViolations(
      'export const ok = createServerFn({ method: "GET" })\n  .middleware([authMiddleware])\n  .handler(async () => 1);',
    ),
    [],
  );
  assert.equal(
    serverFnAuthViolations('export const bad = createServerFn({ method: "GET" })\n  .handler(async () => 1);').length,
    1,
  );
  assert.equal(
    serverFnAuthViolations(
      'export const bad = createServerFn({ method: "GET" })\n  .middleware([otherMiddleware])\n  .handler(async () => 1);',
    ).length,
    1,
  );
  assert.equal(
    serverFnAuthViolations(
      'export const a = createServerFn({ method: "GET" }).middleware([authMiddleware]).handler(async () => 1);\n' +
        'export const b = createServerFn({ method: "POST" }).handler(async () => 2);',
    ).length,
    1,
    "only the unguarded declaration should be flagged",
  );

  // clientUserIdSchemaViolations
  assert.deepEqual(clientUserIdSchemaViolations("const s = z.object({ cookies: z.string() });"), []);
  assert.equal(clientUserIdSchemaViolations("const s = z.object({ userId: z.string() });").length, 1);
  assert.equal(
    clientUserIdSchemaViolations("const s = z.object({ ok: z.boolean() }).extend({ userId: z.string() });").length,
    1,
    "extend() chains must be checked too",
  );
  assert.deepEqual(
    clientUserIdSchemaViolations("handler({ userId: context.userId, gate })"),
    [],
    "plain object literals passing context.userId are not input schemas",
  );

  // vaultTenantViolations
  assert.deepEqual(
    vaultTenantViolations("await sql`select cookies from youtube_vault where user_id = ${context.userId}`;"),
    [],
  );
  assert.equal(
    vaultTenantViolations("await sql`select cookies from youtube_vault limit 1`;").length,
    1,
  );
  assert.deepEqual(
    vaultTenantViolations("await sql`select id from other_table where id = ${context.userId}`;"),
    [],
    "non-vault queries are out of scope",
  );

  // apiRouteQuotaViolations
  assert.deepEqual(apiRouteQuotaViolations("await downloadQuotaResponse(r); await downloadQuotaRefund(r);", "x.ts"), []);
  assert.deepEqual(apiRouteQuotaViolations("metadataBackstopResponse(request);", "x.ts"), []);
  assert.equal(apiRouteQuotaViolations("const x = 1;", "x.ts").length, 1, "no abuse-control call flags once");
  assert.equal(apiRouteQuotaViolations("await downloadQuotaResponse(r);", "x.ts").length, 1, "charge without refund flags once");

  // awaitedMetadataBackstopViolations
  assert.deepEqual(
    awaitedMetadataBackstopViolations("const limited = await metadataBackstopResponse(request);", "x.ts"),
    [],
  );
  assert.equal(
    awaitedMetadataBackstopViolations("const limited = metadataBackstopResponse(request);", "x.ts").length,
    1,
    "an un-awaited async backstop 429s everything",
  );
  assert.deepEqual(
    awaitedMetadataBackstopViolations("const { metadataBackstopResponse } = await import(\"@/lib/guest-limit.server\");", "x.ts"),
    [],
    "the dynamic import binding is not a call",
  );

  // inputValidatorViolations
  assert.deepEqual(
    inputValidatorViolations('const f = createServerFn({ method: "GET" }).validator(v).handler(h);'),
    [],
  );
  assert.equal(
    inputValidatorViolations('const f = createServerFn({ method: "GET" }).inputValidator(v).handler(h);').length,
    1,
  );
  assert.deepEqual(
    inputValidatorViolations("someObj.inputValidator(x)"),
    [],
    "files without createServerFn are out of scope",
  );

  // appMigrationUserFkViolations
  assert.deepEqual(
    appMigrationUserFkViolations('alter table t add constraint fk foreign key (id) references "vault"(id);'),
    [],
  );
  assert.equal(
    appMigrationUserFkViolations('references "user"(id) on delete cascade').length,
    1,
    "quoted user FK flags",
  );
  assert.equal(appMigrationUserFkViolations("references user(id)").length, 1, "unquoted user( flags");
  assert.equal(
    appMigrationUserFkViolations('references public."user" (id)').length,
    1,
    "schema-qualified user still flags",
  );
  assert.deepEqual(
    appMigrationUserFkViolations('references "users"(id); references user_settings(id);'),
    [],
    "similarly-named tables must not match",
  );

  // apiRouteStackLeakViolations
  assert.deepEqual(apiRouteStackLeakViolations("return json({ error: err.message });"), []);
  assert.equal(apiRouteStackLeakViolations("return json({ error: String(err.stack) });").length, 1);
  assert.deepEqual(
    apiRouteStackLeakViolations("const label = err.stackTrace;"),
    [],
    "stackTrace is a different property",
  );
});
