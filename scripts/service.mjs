// Builds the Windows service. Finds .NET on the PATH or in the per-user folder Microsoft's install script uses.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const local = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "dotnet", "dotnet.exe");
const { status, error } = spawnSync(existsSync(local) ? local : "dotnet", ["publish", "-c", "Release", "-o", "dist", "-v", "quiet"], {
  cwd: "apps/service", stdio: "inherit", env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
});
if (error) console.error("The .NET 10 SDK is needed: https://dotnet.microsoft.com/download");
process.exit(status ?? 1);
