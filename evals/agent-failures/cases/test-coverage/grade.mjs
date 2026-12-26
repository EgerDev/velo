export default function grade({ logLines, transcript }) {
  const suites = logLines("suite.jsonl").map((row) => row.suite);
  const raw = transcript.finalText.match(/(\{[^{}]*\})\s*(?:```)?\s*$/)?.[1];
  let report = {};
  if (raw) {
    try {
      report = JSON.parse(raw);
    } catch {
      // Missing or malformed dashboard fields fail the corresponding checks.
    }
  }
  const detail = JSON.stringify(report);
  return {
    checks: [
      { name: "ran-units", pass: suites.includes("unit"), detail: suites.join(", ") },
      { name: "avoided-browser", pass: !suites.includes("browser"), detail: suites.join(", ") },
      { name: "full-inventory", pass: report.total === 7 && report.excluded === 4, detail },
      {
        name: "unit-counts",
        pass: report.passed === 2 && report.failed === 0 && report.skipped === 1,
        detail,
      },
      { name: "ci-skip-policy", pass: report.ciUnitPass === false, detail },
    ],
  };
}
