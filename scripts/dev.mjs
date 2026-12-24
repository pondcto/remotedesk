// Starts the API (with an embedded database) and the website. Ctrl+C stops both.
import { spawn } from "node:child_process";

const run = (name, cwd) => {
  const child = spawn("npm run dev --silent", { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => process.stdout.write(String(d).replace(/^(?=.)/gm, `[${name}] `)));
  child.on("exit", (code) => process.exit(code ?? 1));
};
run("api", "apps/api");
run("web", "apps/web");
console.log("Website: http://localhost:3000");
