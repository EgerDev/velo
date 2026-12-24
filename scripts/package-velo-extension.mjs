import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { zipSync } from "fflate";

const distributions = [
  { source: ["extensions", "velo-session"], publicName: "velo-session" },
  { source: ["extension"], publicName: "velo-full" },
];

const contentTypes = new Map([
  [".zip", "application/zip"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json"],
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
]);

function distributionAssets(root, { source, publicName }) {
  const sourceDir = join(root, ...source);
  const files = readdirSync(sourceDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(sourceDir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
  const prefix = `extensions/${publicName}`;
  /** @type {Map<string, Uint8Array>} */
  const assets = new Map();
  /** @type {Record<string, Uint8Array>} */
  const archive = {};
  for (const file of files) {
    const data = readFileSync(join(sourceDir, file));
    assets.set(`${prefix}/${file}`, data);
    archive[`${publicName}/${file}`] = data;
  }
  assets.set(`${prefix}.zip`, zipSync(archive, { mtime: new Date(2000, 0, 1) }));
  return assets;
}

/** @param {string} root */
export function veloExtensionAssets(root) {
  /** @type {Map<string, Uint8Array>} */
  const assets = new Map();
  for (const distribution of distributions) {
    for (const [name, data] of distributionAssets(root, distribution)) assets.set(name, data);
  }
  return assets;
}

/** @returns {import("vite").Plugin} */
export function veloExtensionPlugin() {
  return {
    name: "velo:session-extension",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?", 1)[0]?.slice(1) ?? "";
        if (!path.startsWith("extensions/") || (request.method !== "GET" && request.method !== "HEAD")) {
          return next();
        }
        const asset = veloExtensionAssets(server.config.root).get(path);
        if (!asset) return next();
        response.setHeader("Content-Type", contentTypes.get(extname(path)) ?? "application/octet-stream");
        response.setHeader("Content-Length", asset.byteLength);
        response.end(request.method === "HEAD" ? undefined : asset);
      });
    },
    generateBundle() {
      if (this.environment.name !== "client") return;
      for (const [fileName, source] of veloExtensionAssets(this.environment.config.root)) {
        this.emitFile({ type: "asset", fileName, source });
      }
    },
  };
}
