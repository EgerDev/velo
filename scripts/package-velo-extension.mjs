import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { zipSync } from "fflate";

const prefix = "extensions/velo-session";
const contentTypes = new Map([
  [".zip", "application/zip"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json"],
  [".html", "text/html; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".png", "image/png"],
]);

/** @param {string} root */
export function veloExtensionAssets(root) {
  const source = join(root, "extensions", "velo-session");
  const files = readdirSync(source, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(source, join(entry.parentPath, entry.name)))
    .sort();
  /** @type {Map<string, Uint8Array>} */
  const assets = new Map(files.map((file) => [
    `${prefix}/${file.split(sep).join("/")}`, readFileSync(join(source, file)),
  ]));
  const archive = Object.fromEntries(
    Array.from(assets, ([name, data]) => [name.slice("extensions/".length), data]),
  );
  assets.set(`${prefix}.zip`, zipSync(archive, { mtime: new Date(2000, 0, 1) }));
  return assets;
}

/** @returns {import("vite").Plugin} */
export function veloExtensionPlugin() {
  return {
    name: "velo:session-extension",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?", 1)[0]?.slice(1) ?? "";
        if (!path.startsWith(prefix) || (request.method !== "GET" && request.method !== "HEAD")) {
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
