// Security rules for .github/workflows, checked as text so the test needs no
// YAML parser. The splitters below assume this repo's layout: job ids indented
// two spaces under `jobs:`, steps six.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const github = new URL("../.github/", import.meta.url);
const read = (path) => readFileSync(new URL(path, github), "utf8").replace(/\r\n/g, "\n");
const workflows = readdirSync(new URL("workflows/", github))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: read(`workflows/${name}`) }));

/** The jobs of a workflow, comments removed so that prose cannot trip a rule. */
function jobs({ name, text }) {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length).replace(/(^|\s)#.*$/gm, "$1");
  const found = body.split(/^(?= {2}[\w-]+:\s*$)/m).filter((chunk) => /^ {2}[\w-]+:/.test(chunk));
  assert.ok(found.length > 0, `${name}: no jobs found`);
  return found.map((chunk) => ({ id: `${name}/${chunk.match(/^ {2}([\w-]+):/)[1]}`, text: chunk }));
}

const steps = (job) => job.text.split(/^(?= {6}- )/m).slice(1);

/** Holds a write scope, a secret or an OIDC token. */
const PRIVILEGED = /:\s*write\b|write-all|secrets\./;
const PACKAGE_CODE = /\b(npm|npx|node|pip3?|python3?|yarn|pnpm|bun)\s/;

for (const workflow of workflows) {
  const { name, text } = workflow;

  test(`${name}: every action is pinned to a commit SHA, with its version in a comment`, () => {
    const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(.*)$/gm)];
    assert.ok(uses.length > 0);
    for (const [, ref] of uses) {
      assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, name);
    }
  });

  test(`${name}: the default token is read-only; jobs opt in to more`, () => {
    assert.match(text, /^permissions: \{\}$|^permissions:\n {2}contents: read\n(?! )/m);
    assert.doesNotMatch(text, /^\s*(?:-\s+)?pull_request_target\b/m);
  });

  test(`${name}: checkout does not leave the token on disk`, () => {
    for (const job of jobs(workflow)) {
      for (const step of steps(job)) {
        if (step.includes("actions/checkout@")) assert.match(step, /persist-credentials: false/, job.id);
      }
    }
  });

  test(`${name}: every job has a timeout`, () => {
    for (const job of jobs(workflow)) assert.match(job.text, /^ {4}timeout-minutes: \d+$/m, job.id);
  });

  test(`${name}: a job with a write scope or a secret runs no package code and restores no cache`, () => {
    for (const job of jobs(workflow)) {
      if (!PRIVILEGED.test(job.text)) continue;
      assert.doesNotMatch(job.text, PACKAGE_CODE, job.id);
      assert.doesNotMatch(job.text, /\bcache:|actions\/cache\b/, job.id);
    }
  });

  test(`${name}: artifacts are downloaded outside the checkout`, () => {
    for (const job of jobs(workflow)) {
      for (const step of steps(job)) {
        if (step.includes("actions/download-artifact@")) assert.match(step, /^\s*path:.*runner\.temp/m, job.id);
      }
    }
  });
}

test("Dependabot leaves in-range updates of auto-update.yml's packages to it", () => {
  const dependabot = read("dependabot.yml");
  const only = read("workflows/auto-update.yml").match(/--only=(\S+)/)[1].split(",");
  const ignored = [
    ...dependabot.matchAll(/dependency-name: (\S+)\n\s+update-types: \[version-update:semver-minor, version-update:semver-patch\]/g),
  ].map((match) => match[1]);
  assert.deepEqual(ignored.sort(), only.sort());
});
