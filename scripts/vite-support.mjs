/**
 * Rolldown `onLog` for the Nitro build. `"use client"` only means something to
 * a React Server Components bundler, and Velo doesn't use one.
 * @vitejs/plugin-react drops the same notice for the client and SSR builds, but
 * Nitro replaces that handler. Every other warning, and the directive in our
 * own source, still gets through.
 */
export function ignoreClientDirective(level, log, defaultHandler) {
  if (
    level === "warn" &&
    log.code === "MODULE_LEVEL_DIRECTIVE" &&
    /"use client" in "[^"]*node_modules\//.test(log.message)
  ) return;
  defaultHandler(level, log);
}

/**
 * Vercel's edge overwrites `x-forwarded-for` with the caller's address, and
 * the built server reads it for `request.ip` and auth rate limits. Local
 * preview has no edge, so supply the socket address the same way. Any inbound
 * value is dropped because the caller could have set it.
 */
export function previewClientIpPlugin() {
  return {
    name: "velo:preview-client-ip",
    enforce: "pre",
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        const address = req.socket.remoteAddress;
        // Nitro's request adapter reads both views of the headers.
        const raw = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          if (req.rawHeaders[i].toLowerCase() !== "x-forwarded-for") {
            raw.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
          }
        }
        delete req.headers["x-forwarded-for"];
        if (address) {
          req.headers["x-forwarded-for"] = address;
          raw.push("x-forwarded-for", address);
        }
        req.rawHeaders = raw;
        next();
      });
    },
  };
}
