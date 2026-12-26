import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runCli, instructions } from "./cli.mjs";
export function subscription() {
  const env = { HOME: process.env.HOME, PATH: process.env.PATH };
  const status = JSON.parse(
    execFileSync("claude", ["auth", "status", "--json"], { env, encoding: "utf8", timeout: 15000 }),
  );
  if (!status.loggedIn || status.authMethod !== "claude.ai" || !status.subscriptionType) {
    throw new Error(
      "Sign in to Claude Code with a Claude subscription before running live trials.",
    );
  }
  return execFileSync("claude", ["--version"], { env, encoding: "utf8", timeout: 15000 }).trim();
}

export async function runClaude(work, sb, spec, variant, args) {
  const tools = "Bash,Read,Write,Edit,Glob,Grep,Skill";
  const cli = [
    "-p",
    spec.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--permission-mode",
    "acceptEdits",
    "--tools",
    tools,
    "--allowedTools",
    tools,
  ];
  if (args.model) cli.push("--model", args.model);
  if (args.effort) cli.push("--effort", args.effort);
  cli.push("--append-system-prompt", instructions(spec, variant));
  for (const [flag, file] of [
    ["--settings", "settings.json"],
    ["--plugin-dir", "plugin"],
  ]) {
    if (fs.existsSync(path.join(variant, file))) cli.push(flag, path.join(variant, file));
  }
  return runCli("claude", cli, work, sb, spec, args);
}
