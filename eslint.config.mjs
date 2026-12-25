import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Modules that only exist on the server. Client/shared `src/` code must reach
 * them through `await import(...)` inside a server handler, never a static
 * import — a static edge would pull node:/pg/youtubei.js into the browser
 * bundle. `allowTypeImports` keeps `import type` / `export type` legal.
 */
const SERVER_ONLY_IMPORT_MESSAGE =
  "Server-only module; client/shared code must not import it statically — move server logic to *.server.ts or use dynamic import() inside a server handler.";
const SERVER_ONLY_PATHS = [
  "pg",
  "@electric-sql/pglite",
  "youtubei.js",
  "bgutils-js",
  "jsdom",
  "socks-proxy-agent",
  "undici",
  "@tanstack/react-start/server",
  "@/lib/db",
  "@/lib/vault-crypto",
  "@/lib/auth/server",
].map((name) => ({ name, message: SERVER_ONLY_IMPORT_MESSAGE, allowTypeImports: true }));

/** Packages that must never ship in runtime `src/` code (dev tooling only). */
const DEV_ONLY_IMPORT_MESSAGE =
  "Dev-only dependency; runtime src/ code must not import it.";
const DEV_ONLY_PATHS = [
  "playwright",
  "eslint",
  "prettier",
  "vite",
  "nitro",
  "typescript",
  "globals",
  "@eslint/js",
  "typescript-eslint",
  "lightningcss",
  "vite-tanstack-config",
].map((name) => ({ name, message: DEV_ONLY_IMPORT_MESSAGE, allowTypeImports: true }));

/** Flat ESLint config for the TanStack Start app-builder template. */
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      ".output/**",
      ".vercel/**",
      ".nitro/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
      // Tooling scratch dirs, not source. `.remember/tmp` holds bare timestamps
      // under a .ts name, which fails the parse and turns `npm run lint` red —
      // and `update:deps` uses lint as a gate, so it would roll back every
      // upgrade for a reason that has nothing to do with the upgrade.
      ".remember/**",
      ".grok/**",
      ".pi/**",
      ".tanstack/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node, ...globals.webextensions },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off",
      // The YouTube client and the PO-token minter are the only two places that
      // run downloaded code in-process; each has an explicit exemption.
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
    },
  },
  // The vendored Vite preset must never be imported — vite.config.ts and
  // tsconfig.json are maintained by hand. Uses the core rule (not the TS
  // extension, whose plugin is only registered for TS files) so .mjs/.js
  // entry points are covered too. Placed before the src/ blocks: client files
  // turn this rule off in favor of the fuller @typescript-eslint list below,
  // which already includes vite-tanstack-config.
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "vite-tanstack-config",
              message:
                "Do not import the vendored vite-tanstack-config preset; keep vite.config.ts and tsconfig.json as they are.",
            },
          ],
        },
      ],
    },
  },
  // Client/server boundary: shared and client code may not statically import
  // server-only modules, Node built-ins, or *.server.ts files. Dynamic
  // import() inside a server handler stays legal (the rule only checks static
  // imports/exports), and `import type` / `export type` stay legal via
  // allowTypeImports — e.g. `import type { ProxyHistory } from "*.server"`.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "**/*.server.ts",
      "**/*.test.ts",
      "src/routes/api/**",
      "src/lib/proxy-test-fixtures/**",
      "src/lib/db.ts",
      "src/lib/vault-crypto.ts",
      "src/lib/auth/server.ts",
      "src/lib/auth/pglite-dialect.ts",
    ],
    rules: {
      "no-restricted-imports": "off",
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [...SERVER_ONLY_PATHS, ...DEV_ONLY_PATHS],
          patterns: [
            {
              group: ["node:*"],
              allowTypeImports: true,
              message:
                "Node built-ins cannot be statically imported into client/shared code; move server logic to *.server.ts or use dynamic import() inside a server handler.",
            },
            {
              group: [
                "**/*.server",
                "**/*.server.ts",
                "./*.server",
                "./*.server.ts",
                "../*.server",
                "../*.server.ts",
                "@/**/*.server",
                "@/**/*.server.ts",
              ],
              allowTypeImports: true,
              message:
                "Server-only modules (*.server.ts) cannot be statically imported into client/shared code; use dynamic import() inside a server handler.",
            },
          ],
        },
      ],
    },
  },
  // Server-side files are exempt from the boundary above but still must not
  // pull dev-only tooling into the runtime bundle.
  {
    files: [
      "src/**/*.server.ts",
      "src/lib/db.ts",
      "src/lib/vault-crypto.ts",
      "src/lib/auth/server.ts",
      "src/lib/auth/pglite-dialect.ts",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { paths: DEV_ONLY_PATHS },
      ],
    },
  },
  // API routes run on the server but keep the *.server boundary: helpers are
  // reached via dynamic import() inside the HTTP handler (captions.ts,
  // download.ts, relay.ts). Two static edges stay legal: ipv4-bind.server
  // (the direct YouTube transport) and auth/server (Better Auth handler).
  {
    files: ["src/routes/api/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: DEV_ONLY_PATHS,
          patterns: [
            {
              group: [
                "**/*.server",
                "**/*.server.ts",
                "./*.server",
                "./*.server.ts",
                "../*.server",
                "../*.server.ts",
                "@/**/*.server",
                "@/**/*.server.ts",
                "!@/lib/ipv4-bind.server",
                "!@/lib/auth/server",
              ],
              allowTypeImports: true,
              message:
                "API routes must not statically import *.server helpers — use dynamic import() inside the HTTP handler (see captions.ts/download.ts/relay.ts).",
            },
          ],
        },
      ],
    },
  },
  // Browser code reads Vite-injected env via import.meta.env; process.env only
  // exists on the server. Scoped to client UI/routes — server routes and
  // *.server.ts legitimately read process.env.
  {
    files: ["src/components/**/*.{ts,tsx}", "src/routes/*.{ts,tsx}", "src/router.tsx"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message: "Use import.meta.env.VITE_* in browser code; process.env is server-only.",
        },
      ],
    },
  },
  // Disable rules that conflict with Prettier formatting.
  prettier,
);
