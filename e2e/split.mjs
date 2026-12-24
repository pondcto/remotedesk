// The end-to-end test with the website and the API on different addresses, as with Vercel and Railway.
// "vercel" as argument: the API has no address under the website's domain.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { SPLITS } from "./rig.mjs";

const mode = process.argv[2] ?? "1";
if (!SPLITS[mode]) throw new Error(`Unknown mode ${mode}`);
const env = { ...process.env, ...SPLITS[mode], NEXT_TELEMETRY_DISABLED: "1" };
// Building into another folder makes Next.js add that folder to tsconfig.json, which isn't wanted there.
const config = "apps/web/tsconfig.json", before = readFileSync(config);
const { status, stdout, stderr } = spawnSync(process.execPath, ["../../node_modules/next/dist/bin/next", "build", "--webpack"], { cwd: "apps/web", env, encoding: "utf8" });
writeFileSync(config, before);
if (status) {
  console.error(stdout + stderr);
  process.exit(status);
}
process.exit(spawnSync(process.execPath, ["e2e/run.mjs"], { env: { ...env, E2E_SPLIT: mode }, stdio: "inherit" }).status ?? 1);
