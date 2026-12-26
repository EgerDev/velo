import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { here, read } from "./fixture.mjs";

export function saveJson(file, value) {
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2));
  renameSync(file + ".tmp", file);
}

// Fingerprint only the experiment sources, never the checkout's private data
// or the large and changing results and dependency directories.
function inputs(meta) {
  const hash = createHash("sha256");
  function add(file) {
    const location = join(here, file);
    let content;
    try {
      content = readFileSync(location);
    } catch (error) {
      if (error.code !== "EISDIR") throw error;
      for (const entry of readdirSync(location).sort()) add(join(file, entry));
      return;
    }
    hash.update(JSON.stringify([file, content.length])).update(content);
  }
  for (const file of ["run.mjs", "lib", "stubs", "cases"]) add(file);
  for (const variant of new Set(["baseline", ...meta.variants])) {
    const dir = join("variants", variant);
    add(dir);
    const files = JSON.parse(read(join(here, dir, "project-files.json")) || "{}");
    for (const file of [...(files.all || []), ...(files.velo || [])]) add(join("../..", file));
  }
  return hash.digest("hex");
}

export function pendingTrials(dir, rows, meta, resume) {
  const file = join(dir, "experiment.json");
  meta.inputs = inputs(meta);
  if (!resume) {
    saveJson(file, meta);
    return rows;
  }
  if (existsSync(join(dir, "results.json"))) throw new Error("Run already finalized");
  const original = JSON.parse(readFileSync(file, "utf8"));
  meta.started = original.started;
  if (JSON.stringify(original) !== JSON.stringify(meta)) {
    throw new Error(
      "Experiment changed. Restore the same inputs and options or start a fresh run.",
    );
  }
  return rows.filter((row) => {
    const saved = read(join(dir, row.file));
    if (!saved) return true;
    const result = JSON.parse(saved);
    if (
      !Object.keys(row).every((key) => row[key] === result[key]) ||
      !(result.grade || result.invalid)
    )
      throw new Error("Invalid saved trial " + row.file);
    Object.assign(row, result);
    return false;
  });
}
