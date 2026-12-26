import { instructions, runCli } from "./cli.mjs";
import { astraModel } from "./astra-events.mjs";
export { astraModel };

export function runAstra(work, sb, spec, variant, args) {
  const guidance = instructions(spec, variant).replace(/<runtime_info>.*?<\/runtime_info>/s, "");
  const scope =
    "Use only this local fixture and its supplied tools. Do not access external services or delegate work. Read CLAUDE.md when present alongside AGENTS.md.";
  const cli = [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--no-subagents",
    "--no-read-memories",
    "--web-search",
    "disabled",
    "--sandbox",
    "workspace-write",
    "--add-dir",
    sb,
    "--approvals-reviewer",
    "auto-review",
    "--model",
    astraModel,
    "--effort",
    "high",
    "-c",
    "allow_login_shell=false",
    "-c",
    "developer_instructions=" + JSON.stringify(guidance + "\n\n" + scope),
    spec.prompt,
  ];
  return runCli("codex", cli, work, sb, spec, args);
}
