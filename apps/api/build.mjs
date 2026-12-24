import { readFileSync } from "node:fs";
import { build } from "esbuild";

const { dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
await build({
  entryPoints: ["src/index.ts"], outfile: "dist/index.js", bundle: true, platform: "node", format: "esm", target: "node24", sourcemap: true,
  // Only our own code is bundled. The protocol package ships as TypeScript, so it has to be included.
  external: Object.keys(dependencies).filter((d) => d !== "@remotemorrow/protocol").flatMap((d) => [d, `${d}/*`]),
});
