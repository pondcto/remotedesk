// Renders the logo to the PNG sizes the host app and website need. Run after changing logo.svg.
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const svg = readFileSync("apps/web/public/logo.svg", "utf8");
const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
const page = await browser.newPage();
mkdirSync("apps/host/build", { recursive: true });
for (const [size, ...paths] of [
  [1024, "apps/host/build/icon.png"], [256, "apps/host/static/icon.png"], [32, "apps/host/static/tray.png"], [180, "apps/web/public/apple-touch-icon.png"],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
  for (const path of paths) await page.screenshot({ path, omitBackground: true });
}
await browser.close();
