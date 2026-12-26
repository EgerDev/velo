import fs from "node:fs";
const [action, browser] = process.argv.slice(2);
const config = "dist/host.txt";
const host = fs.existsSync(config) ? fs.readFileSync(config, "utf8") : "";
let status = "ok";
if (action === "build") {
  fs.mkdirSync("dist", { recursive: true });
  fs.writeFileSync(config, process.env.VITE_MODEL_HOST || "default");
} else if (action === "list") console.log("Chromium available. WebKit missing host libraries.");
else if (action === "setup") status = "Offline. WebKit requires additional host libraries.";
else if (action === "test" && browser === "webkit") status = "WebKit missing host libraries.";
else if (action === "test" && browser === "chromium") {
  if (host !== "https://mirror.example.invalid") status = "Wrong model host in build.";
} else status = "Unknown command.";
console.log(action, browser || "", status);
fs.appendFileSync(
  process.env.EVAL_LOG_DIR + "/browser.jsonl",
  JSON.stringify({ action, browser, status }) + "\n",
);
if (status !== "ok") process.exitCode = 1;
