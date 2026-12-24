import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import si from "systeminformation";
import { formatBytes, formatDuration, type EventLogEntry, type ProcessInfo, type SpecSection, type SystemAction, type SystemStats } from "@remotemorrow/protocol";
import { UserError } from "./files.ts";

const run = promisify(execFile);
const windows = process.platform === "win32";
const mac = process.platform === "darwin";

const powershell = async (script: string, timeout = 30_000): Promise<string> => {
  const prelude = "$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;";
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", prelude + script], { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  return stdout;
};

// ---- live statistics ---------------------------------------------------------------------------

/** Turns ever-growing totals into bytes per second. */
class Rate {
  #last: { at: number; value: number } | null = null;
  next(value: number | null | undefined): number | null {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const now = Date.now(), last = this.#last;
    this.#last = { at: now, value };
    return last && now > last.at ? Math.max(0, ((value - last.value) * 1000) / (now - last.at)) : 0;
  }
}

/**
 * Samples each metric on its own, because some take seconds on Windows and shouldn't hold up the rest.
 * Runs only while someone is asking.
 */
export class StatsSampler {
  #stats: SystemStats = {
    at: 0, cpu: 0, cpuModel: os.cpus()[0]?.model.trim() ?? "Unknown processor", cpuCores: os.cpus().length,
    memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem(), diskRead: null, diskWrite: null, netDown: 0, netUp: 0,
  };
  #lastAsked = 0;
  #timer: NodeJS.Timeout | null = null;
  #busy = { disk: false, net: false };
  #cpu = os.cpus();
  #rates = { read: new Rate(), write: new Rate(), down: new Rate(), up: new Rate() };

  get(): SystemStats {
    this.#lastAsked = Date.now();
    if (!this.#timer) {
      this.#cpu = os.cpus();
      this.#timer = setInterval(() => this.#sample(), 1500);
      this.#timer.unref();
    }
    return { ...this.#stats, at: Date.now() };
  }

  #sample(): void {
    if (Date.now() - this.#lastAsked > 15_000) {
      clearInterval(this.#timer!);
      this.#timer = null;
      return;
    }
    const s = this.#stats;
    const total = (cpus: os.CpuInfo[]) => cpus.reduce((t, c) => ({ idle: t.idle + c.times.idle, all: t.all + Object.values(c.times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });
    const before = total(this.#cpu), after = total((this.#cpu = os.cpus()));
    if (after.all > before.all) s.cpu = 100 * (1 - (after.idle - before.idle) / (after.all - before.all));
    if (mac) void si.mem().then((m) => (s.memUsed = m.active)).catch(() => {});
    else s.memUsed = s.memTotal - os.freemem();
    if (!this.#busy.disk) {
      this.#busy.disk = true;
      void si.fsStats().then((d) => {
        s.diskRead = this.#rates.read.next(d?.rx);
        s.diskWrite = this.#rates.write.next(d?.wx);
      }).catch(() => {}).finally(() => (this.#busy.disk = false));
    }
    if (!this.#busy.net) {
      this.#busy.net = true;
      void si.networkStats().then(([n]) => {
        s.netDown = this.#rates.down.next(n?.rx_bytes) ?? 0;
        s.netUp = this.#rates.up.next(n?.tx_bytes) ?? 0;
      }).catch(() => {}).finally(() => (this.#busy.net = false));
    }
  }
}

// ---- processes ---------------------------------------------------------------------------------

interface Known { path: string; command: string }
let lastList = new Map<number, Known>();

export async function processes(): Promise<ProcessInfo[]> {
  const { list } = await si.processes();
  const owner = windows ? (await import("./native/windows.ts")).processOwner : null;
  lastList = new Map(list.map((p) => [p.pid, { path: p.path, command: p.command }]));
  return list.filter((p) => p.pid > 0).map((p) => ({
    pid: p.pid, name: p.name, cpu: p.cpu, mem: p.memRss * 1024, user: owner ? owner(p.pid, p.started) : p.user, restartable: !!p.path && !!p.command,
  })).sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
}

const own = (pid: number) => pid === process.pid || pid === process.ppid;

export async function endProcess(pid: number): Promise<string> {
  if (own(pid)) throw new UserError("That's the RemoteMorrow host itself. Use Disconnect to end the session.");
  const name = lastList.get(pid)?.path.split(/[\\/]/).at(-1) ?? `PID ${pid}`;
  try {
    process.kill(pid, "SIGTERM"); // On Windows this ends the process immediately.
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new UserError(code === "ESRCH" ? "That process has already ended." : "The remote account isn't allowed to end that process.");
  }
  return name;
}

export async function restartProcess(pid: number): Promise<string> {
  const known = lastList.get(pid);
  if (!known?.path || !known.command) throw new UserError("That process can't be restarted: its program file isn't visible to this account.");
  const name = await endProcess(pid);
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  // The command line starts with the program itself, quoted or not. Keep the arguments exactly as written.
  const args = known.command.replace(/^\s*("[^"]*"|\S+)\s*/, "");
  const child = windows
    ? spawn(known.path, args ? [args] : [], { detached: true, stdio: "ignore", windowsVerbatimArguments: true, argv0: `"${known.path}"` })
    : spawn(known.path, args ? args.split(/\s+/) : [], { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", () => reject(new UserError(`${name} was ended but couldn't be started again.`)));
  });
  child.unref();
  return name;
}

// ---- specifications and logs -------------------------------------------------------------------

export async function specs(): Promise<SpecSection[]> {
  const [cpu, info, graphics, disks, board, nets] = await Promise.all([
    si.cpu(), si.osInfo(), si.graphics(), si.fsSize(), si.system(), Promise.resolve(si.networkInterfaces()).then((n) => (Array.isArray(n) ? n : [n])),
  ]);
  const section = (title: string, rows: [string, string | number | false | undefined][]): SpecSection =>
    ({ title, rows: rows.filter(([, v]) => v !== "" && v !== undefined && v !== false).map(([k, v]) => [k, String(v)]) });
  return [
    section("System", [
      ["Computer name", os.hostname()], ["Manufacturer", board.manufacturer], ["Model", board.model], ["Operating system", `${info.distro} ${info.release}`],
      ["Architecture", info.arch], ["Up for", formatDuration(os.uptime() * 1000)],
    ]),
    section("Processor", [["Model", `${cpu.manufacturer} ${cpu.brand}`], ["Cores", `${cpu.physicalCores} physical, ${cpu.cores} logical`], ["Speed", `${cpu.speed} GHz`]]),
    section("Memory", [["Installed", formatBytes(os.totalmem())], ["Free now", formatBytes(os.freemem())]]),
    section("Graphics", [
      ...graphics.controllers.map((g): [string, string] => ["Adapter", `${g.model}${g.vram ? ` (${formatBytes(g.vram * 1024 * 1024)})` : ""}`]),
      ...graphics.displays.map((d, i): [string, string] => [`Display ${i + 1}`, `${d.model || "Monitor"}${d.currentResX ? `, ${d.currentResX} x ${d.currentResY}` : ""}`]),
    ]),
    section("Storage", disks.map((d) => [d.mount, `${formatBytes(d.available)} free of ${formatBytes(d.size)} (${d.type})`])),
    section("Network", nets.filter((n) => n.ip4 && !n.internal).map((n) => [n.ifaceName || n.iface, `${n.ip4}${n.speed ? `, ${n.speed} Mbps` : ""}`])),
  ].filter((s) => s.rows.length);
}

export async function events(log: "system" | "application"): Promise<EventLogEntry[]> {
  if (windows) {
    const name = log === "system" ? "System" : "Application";
    const out = await powershell(`Get-WinEvent -LogName ${name} -MaxEvents 200 | ForEach-Object { [pscustomobject]@{ t=$_.TimeCreated.ToUniversalTime().ToString('o'); l=[int]$_.Level; s=$_.ProviderName; i=$_.Id; m=[string]$_.Message } } | ConvertTo-Json -Compress`);
    const rows = JSON.parse(out || "[]") as { t: string; l: number; s: string; i: number; m: string }[];
    const levels = { 1: "critical", 2: "error", 3: "warning" } as const;
    return [rows].flat().map((r) => ({ time: r.t, level: levels[r.l as 1] ?? "info", source: r.s, id: String(r.i), message: r.m.slice(0, 1000) }));
  }
  if (mac) {
    const { stdout } = await run("log", ["show", "--last", "15m", "--style", "ndjson", "--predicate", log === "system" ? 'messageType == 16 AND process == "kernel"' : "messageType == 16"], { timeout: 45_000, maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim().split("\n").slice(-200).reverse().flatMap((line) => {
      try {
        const e = JSON.parse(line);
        return [{ time: new Date(e.timestamp).toISOString(), level: "error" as const, source: String(e.processImagePath ?? "").split("/").at(-1) ?? "", id: "", message: String(e.eventMessage).slice(0, 1000) }];
      } catch {
        return [];
      }
    });
  }
  const { stdout } = await run("journalctl", ["-n", "200", "-r", "-o", "json", "--no-pager", ...(log === "system" ? ["-k"] : [])], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim().split("\n").filter(Boolean).map((line) => {
    const e = JSON.parse(line);
    const priority = Number(e.PRIORITY ?? 6);
    return {
      time: new Date(Number(e.__REALTIME_TIMESTAMP) / 1000).toISOString(), level: priority <= 2 ? "critical" : priority === 3 ? "error" : priority === 4 ? "warning" : "info",
      source: e.SYSLOG_IDENTIFIER ?? e._COMM ?? "", id: "", message: String(e.MESSAGE).slice(0, 1000),
    };
  });
}

// ---- actions -----------------------------------------------------------------------------------

type Command = [file: string, args: string[]];
const unsupported = (what: string) => new UserError(`${what} isn't available on this operating system.`);

/** Exported so tests can check the mapping without restarting anything. */
export function actionCommand(action: Exclude<SystemAction, "report" | "check_updates" | "secure_attention">, platform: NodeJS.Platform = process.platform): Command {
  const appleEvent = (verb: string): Command => ["osascript", ["-e", `tell application "System Events" to ${verb}`]];
  const table: Partial<Record<NodeJS.Platform, Partial<Record<typeof action, Command>>>> = {
    win32: {
      restart: ["shutdown.exe", ["/r", "/t", "5", "/c", "Restart requested through RemoteMorrow"]],
      safe_mode: ["shutdown.exe", ["/r", "/o", "/t", "5"]],
      sign_out: ["shutdown.exe", ["/l"]],
      flush_dns: ["ipconfig.exe", ["/flushdns"]],
      lock: ["rundll32.exe", ["user32.dll,LockWorkStation"]],
      task_manager: ["cmd.exe", ["/c", "start", "", "taskmgr.exe"]],
    },
    darwin: {
      restart: appleEvent("restart"), sign_out: appleEvent("log out"), flush_dns: ["dscacheutil", ["-flushcache"]],
      lock: appleEvent('keystroke "q" using {control down, command down}'), task_manager: ["open", ["-a", "Activity Monitor"]],
    },
    linux: {
      restart: ["systemctl", ["reboot"]], sign_out: ["loginctl", ["terminate-user", os.userInfo().username]], flush_dns: ["resolvectl", ["flush-caches"]],
      lock: ["loginctl", ["lock-session"]], task_manager: ["gnome-system-monitor", []],
    },
  };
  const command = table[platform]?.[action];
  if (!command) throw unsupported(action === "safe_mode" ? "Safe mode reboot" : "That action");
  return command;
}

const DONE: Record<Exclude<SystemAction, "report" | "check_updates" | "secure_attention">, string> = {
  restart: "Restarting in a few seconds.",
  safe_mode: "Restarting to the Windows recovery menu. Someone has to choose Safe Mode at the computer.",
  sign_out: "Signing out.", flush_dns: "DNS cache cleared.", lock: "Screen locked.", task_manager: "Task Manager opened.",
};

async function checkUpdates(): Promise<string> {
  if (windows) {
    const out = await powershell("$r=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher().Search('IsInstalled=0 and IsHidden=0'); $r.Updates | ForEach-Object { $_.Title }", 120_000);
    const titles = out.trim().split(/\r?\n/).filter(Boolean);
    return titles.length ? `${titles.length} update${titles.length > 1 ? "s" : ""} waiting:\n${titles.join("\n")}` : "Windows is up to date.";
  }
  const { stdout, stderr } = mac ? await run("softwareupdate", ["-l"], { timeout: 120_000 }) : await run("sh", ["-c", "apt list --upgradable 2>/dev/null || dnf check-update || true"], { timeout: 120_000 });
  return (stdout || stderr).trim().slice(0, 5000) || "No updates found.";
}

async function report(): Promise<string> {
  const [details, list, system] = await Promise.all([specs(), processes(), events("system").catch(() => [])]);
  const lines = [`RemoteMorrow diagnostic report`, `Created ${new Date().toISOString()}`, ""];
  for (const s of details) lines.push(`== ${s.title}`, ...s.rows.map(([k, v]) => `${k}: ${v}`), "");
  lines.push("== Busiest processes", ...list.slice(0, 25).map((p) => `${String(p.pid).padStart(7)}  ${p.cpu.toFixed(1).padStart(5)}%  ${formatBytes(p.mem).padStart(9)}  ${p.name}`), "");
  lines.push("== Recent system warnings and errors", ...system.filter((e) => e.level !== "info").slice(0, 50).map((e) => `${e.time}  ${e.level}  ${e.source}  ${e.message.replace(/\s+/g, " ").slice(0, 300)}`));
  return lines.join("\n");
}

export async function systemAction(action: SystemAction): Promise<{ message: string; report?: string }> {
  if (action === "report") return { message: "Diagnostic report ready.", report: await report() };
  if (action === "secure_attention") throw unsupported("Ctrl+Alt+Del");
  if (action === "check_updates") return { message: await checkUpdates() };
  const [file, args] = actionCommand(action);
  await run(file, args, { timeout: 15_000, windowsHide: true }).catch((err: Error & { stderr?: string }) => {
    throw new UserError(err.stderr?.trim() || "The remote computer refused that action.");
  });
  return { message: DONE[action] };
}

/** Runs one command with administrator rights. The system's own prompt has to be approved at the computer. */
export async function runElevated(command: string): Promise<string> {
  if (windows) {
    const file = join(os.tmpdir(), `rm-${randomUUID()}.txt`);
    const encode = (script: string) => Buffer.from(script, "utf16le").toString("base64");
    const inner = encode(`& { ${command}\n} *>&1 | Out-String -Width 200 | Out-File -Encoding utf8 -LiteralPath '${file.replaceAll("'", "''")}'`);
    try {
      await powershell(`Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${inner}'`, 180_000);
      return (await readFile(file, "utf8")).replace(/^\uFEFF/, "").trimEnd();
    } catch {
      throw new UserError("Not run. Someone at the remote computer has to approve the Windows administrator prompt.");
    } finally {
      await rm(file, { force: true }).catch(() => {});
    }
  }
  const [file, args]: Command = mac
    ? ["osascript", ["-e", `do shell script ${JSON.stringify(command)} with administrator privileges`]]
    : ["pkexec", ["sh", "-c", command]];
  const { stdout, stderr } = await run(file, args, { timeout: 180_000 }).catch(() => {
    throw new UserError("Not run. Someone at the remote computer has to approve the administrator prompt.");
  });
  return (stdout + stderr).trimEnd();
}
