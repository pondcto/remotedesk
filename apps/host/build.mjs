import { cpSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const production = process.argv.includes("--production");
const common = { bundle: true, minify: production, sourcemap: production ? false : "linked", logLevel: "warning", define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") } };

rmSync("dist", { recursive: true, force: true });
await Promise.all([
  // Native modules can't be bundled, so they stay real dependencies. Everything else goes in.
  build({
    ...common, entryPoints: { main: "src/main.ts", worker: "src/worker.ts" }, outdir: "dist", outExtension: { ".js": ".cjs" }, platform: "node", format: "cjs", target: "node24", external: ["electron", "koffi", "node-pty", "systeminformation"],
    define: { ...common.define, "import.meta.dirname": "__dirname" },
  }),
  build({ ...common, entryPoints: { preload: "src/preload.ts", "preload-engine": "src/preload-engine.ts" }, outdir: "dist", outExtension: { ".js": ".cjs" }, platform: "node", format: "cjs", external: ["electron"] }),
  build({ ...common, entryPoints: { ui: "src/ui/app.tsx", engine: "src/engine/engine.ts" }, outdir: "dist", platform: "browser", format: "esm", target: "chrome140", jsx: "automatic" }),
  build({ ...common, entryPoints: { ui: "src/ui/styles.css" }, outdir: "dist" }),
]);
const html = (name, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'">
<title>RemoteMorrow Host</title>${body}<script type="module" src="${name}.js"></script></body></html>`;
writeFileSync("dist/ui.html", html("ui", '<link rel="stylesheet" href="ui.css"></head><body><div id="root"></div>'));
writeFileSync("dist/engine.html", html("engine", "</head><body>"));
cpSync("static", "dist/static", { recursive: true });
