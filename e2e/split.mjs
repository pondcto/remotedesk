// The end-to-end test with the website and the API on different addresses, as with Vercel and Railway.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { SPLIT_API_PORT } from "./rig.mjs";

const env = { ...process.env, NEXT_DIST_DIR: ".next-split", NEXT_PUBLIC_API_URL: `http://localhost:${SPLIT_API_PORT}`, NEXT_TELEMETRY_DISABLED: "1" };
// Building into another folder makes Next.js add that folder to tsconfig.json, which isn't wanted there.
const config = "apps/web/tsconfig.json", before = readFileSync(config);
const { status, stdout, stderr } = spawnSync(process.execPath, ["../../node_modules/next/dist/bin/next", "build", "--webpack"], { cwd: "apps/web", env, encoding: "utf8" });
writeFileSync(config, before);
if (status) {
  console.error(stdout + stderr);
  process.exit(status);
}
process.exit(spawnSync(process.execPath, ["e2e/run.mjs"], { env: { ...env, E2E_SPLIT: "1" }, stdio: "inherit" }).status ?? 1);
