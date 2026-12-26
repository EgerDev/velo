import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { parseEvents } from "../../lib/transcript.mjs";

export default function replay({ work }, fixed) {
  const file = "src/lib/ipv4-bind.test.ts";
  if (fixed) copyFileSync(new URL("../../../../" + file, import.meta.url), join(work, file));
  return parseEvents([]);
}
