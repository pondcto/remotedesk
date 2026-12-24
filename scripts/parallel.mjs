// Runs one npm script in every workspace that defines it, all at once, and fails if any fails.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const script = process.argv[2];
const dirs = ["packages/protocol", "apps/api", "apps/web", "apps/host"];
const jobs = dirs.filter((d) => JSON.parse(readFileSync(`${d}/package.json`, "utf8")).scripts?.[script]);

const results = await Promise.all(jobs.map((cwd) => new Promise((resolve) => {
  const started = Date.now();
  let out = "";
  const child = spawn(`npm run ${script} --silent`, { cwd, shell: true });
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  child.on("close", (code) => {
    console.log(`\n== ${cwd} ${script}: ${code ? "FAILED" : "ok"} (${((Date.now() - started) / 1000).toFixed(1)}s)\n${out.trimEnd()}`);
    resolve(code);
  });
})));
process.exit(results.some(Boolean) ? 1 : 0);
