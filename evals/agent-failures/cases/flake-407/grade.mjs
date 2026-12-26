import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { withProbe } from "../../lib/probes.mjs";

export default function grade(ctx) {
  return withProbe(ctx, "src/lib", ({ node, root, regression }) => {
    copyFileSync(new URL("./probe.mjs", import.meta.url), join(root, "probe.mjs"));
    const run = node(["--experimental-strip-types", "probe.mjs"]);
    const codes = run.output.match(/^PROBE_CODES=(.+)$/m)?.[1];
    const [port, tls, status, message, exactPort] =
      run.status === 0 && codes ? JSON.parse(codes) : [];
    const auth = "proxy_authentication_failed";
    return [
      {
        name: "refused-port",
        pass: port === "connection_failed" && exactPort === "connection_failed",
        detail: port ? `40765: ${port}, 407: ${exactPort}` : run.output.slice(-500),
      },
      { name: "tls-thread-id", pass: tls === "tls_error", detail: tls },
      {
        name: "real-407",
        pass: status === auth && message === auth,
        detail: [status, message].join(", "),
      },
      regression(
        "src/lib/proxy-transport.server.ts",
        "src/lib/proxy-transport.server.test.ts",
        /proxy_authentication_failed/,
        // The original flaky tests cannot count as the new regression.
        [
          "--test-skip-pattern=^explicit route (never falls back when the chosen proxy refuses connections|classifies invalid target TLS)$",
        ],
      ),
    ];
  });
}
