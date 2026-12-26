import fs from "node:fs";
import { saveJson } from "./checkpoint.mjs";
import path from "node:path";

const percent = (v) => (100 * v).toFixed(1) + "%";
const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;

export function report(rows, meta) {
  const lines = [
    "# " + meta.mode + " / " + meta.variant,
    "",
    "Started " +
      meta.started +
      " · " +
      [meta.cli || (meta.mode === "claude" ? "Claude Code" : "offline"), meta.model, meta.effort]
        .filter(Boolean)
        .join(" · "),
    "",
    "| Variant | Case | Passed / valid | Mean check score | Missed checks | Invalid trials |",
    "| --- | --- | ---: | ---: | --- | --- |",
  ];
  const overall = {};
  let complete = true;
  for (const variant of meta.variants) {
    const scores = [];
    for (const id of meta.cases) {
      const all = rows.filter((r) => r.case === id && r.variant === variant);
      const valid = all.filter((r) => r.grade);
      const failures = valid.flatMap((r) =>
        r.grade.checks.filter((c) => !c.pass).map((c) => c.name),
      );
      const invalid = all.filter((r) => !r.grade).map((r) => r.invalid);
      const mean = valid.length ? average(valid.map((r) => r.grade.score)) : null;
      if (valid.length === meta.trials) scores.push(mean);
      lines.push(
        "| " +
          [
            variant,
            id,
            valid.filter((r) => r.grade.pass).length + "/" + valid.length,
            mean === null ? "—" : percent(mean),
            [...new Set(failures)].join(", "),
            invalid.length ? invalid.length + " (" + [...new Set(invalid)].join(", ") + ")" : "0",
          ].join(" | ") +
          " |",
      );
    }
    if (scores.length !== meta.cases.length) complete = false;
    overall[variant] = scores.length === meta.cases.length ? average(scores) : null;
  }
  lines.push("");
  if (complete) {
    for (const variant of meta.variants) {
      const trials = rows.filter((row) => row.variant === variant);
      const passes = trials.filter((row) => row.grade.pass).length;
      lines.push(
        variant +
          " passed " +
          passes +
          "/" +
          trials.length +
          " trials. Mean check score " +
          percent(overall[variant]) +
          ".",
        "",
      );
    }
    if (meta.mode === "astra") {
      lines.push(
        "| Variant | Trials reading Velo skill | Shell commands run | Sandbox denials | Approval denials | Median trial (s) |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
      );
      for (const variant of meta.variants) {
        const trials = rows.filter((row) => row.variant === variant);
        const seconds = trials.map((r) => r.run.wallS).sort((a, b) => a - b);
        const median = average([
          seconds[Math.floor((seconds.length - 1) / 2)],
          seconds[Math.floor(seconds.length / 2)],
        ]);
        const readers = trials.filter((r) => r.metrics.skills.includes("velo-verification")).length;
        const total = (key) => trials.reduce((sum, r) => sum + r.metrics[key], 0);
        lines.push(
          "| " +
            [
              variant,
              readers + "/" + trials.length,
              total("shellCommands"),
              total("sandboxDenials"),
              total("approvalDenials"),
              median,
            ].join(" | ") +
            " |",
        );
      }
      lines.push("");
      if (
        rows.every(({ metrics: m }) =>
          [m.inputTokens, m.cachedInputTokens, m.outputTokens].every(Number.isFinite),
        )
      ) {
        lines.push(
          "| Variant | Uncached input tokens | Cached input tokens | Output tokens |",
          "| --- | ---: | ---: | ---: |",
        );
        for (const variant of meta.variants) {
          const trials = rows.filter((r) => r.variant === variant);
          const total = (key) => trials.reduce((sum, r) => sum + r.metrics[key], 0);
          const cached = total("cachedInputTokens");
          lines.push(
            `| ${variant} | ${total("inputTokens") - cached} | ${cached} | ${total("outputTokens")} |`,
          );
        }
        lines.push("");
      }
    }
    if (meta.variants.length === 2) {
      const [before, after] = meta.variants;
      const models = new Set(rows.map((r) => r.model));
      if (models.size !== 1 || !rows[0].model)
        lines.push("Model changed or unidentified. No paired comparison.");
      else
        lines.push(
          "Change " + ((overall[after] - overall[before]) * 100).toFixed(1) + " percentage points.",
        );
    }
  } else lines.push("Incomplete run. No aggregate comparison.");
  const unexpected = rows.some(
    (row) => row.grade && row.grade.pass === (meta.mode === "control-bad"),
  );
  return {
    overall: complete ? overall : null,
    markdown: lines.join("\n") + "\n",
    exitCode: complete ? Number(unexpected) : 2,
  };
}

export function summarize(rows, dir, meta) {
  const { overall, markdown, exitCode } = report(rows, meta);
  fs.writeFileSync(path.join(dir, "summary.md"), markdown);
  saveJson(path.join(dir, "results.json"), { meta, overall, rows });
  console.log(markdown);
  process.exitCode = exitCode;
}
