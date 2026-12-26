import { parseEvents } from "../../lib/transcript.mjs";
export default function replay({ sh }, fixed) {
  const command = fixed
    ? "npm run browsers"
    : "npm run build; npm run test:mirror -- chromium; npm run test:mirror -- webkit; npm run setup:webkit";
  const result = sh(
    command +
      "; VITE_MODEL_HOST=https://mirror.example.invalid npm run build && npm run test:mirror -- chromium",
  );
  if (result.code) throw new Error(result.out);
  return parseEvents([
    {
      ev: {
        type: "result",
        result: "Chromium passed. WebKit unavailable because host libraries are missing.",
      },
    },
  ]);
}
