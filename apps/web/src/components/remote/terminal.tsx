"use client";
import "@xterm/xterm/css/xterm.css";
import type { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { Activity, Code, Copy, Cpu, FileText, Globe, HardDrive, MemoryStick, RefreshCw, RotateCw, Shield, Signal, SquareTerminal, Trash2, Wifi, Wrench } from "lucide-react";
import { formatBytes, type SystemAction, type SystemStats } from "@remotemorrow/protocol";
import type { RemoteSession } from "@/lib/remote/session";
import { Alert, Button, Card, cx, Input, Modal, Select, useFeedback, useSubmit } from "../ui";
import { Legend, SERIES, Sparkline } from "./charts";
import { useSession } from "./hooks";
import { useSystemAction } from "./screen";
import { ProcessTable } from "./system";

const SCRIPTS = {
  windows: [["System summary", "systeminfo"], ["Network addresses", "ipconfig /all"], ["Listening ports", "netstat -ano | findstr LISTENING"], ["Free disk space", "Get-PSDrive -PSProvider FileSystem"], ["Stopped automatic services", "Get-Service | Where-Object { $_.StartType -eq 'Automatic' -and $_.Status -ne 'Running' }"], ["Test the internet connection", "ping 1.1.1.1"]],
  macos: [["System summary", "system_profiler SPSoftwareDataType SPHardwareDataType"], ["Network addresses", "ifconfig"], ["Listening ports", "lsof -iTCP -sTCP:LISTEN -n -P"], ["Free disk space", "df -h"], ["Test the internet connection", "ping -c 4 1.1.1.1"]],
  linux: [["System summary", "uname -a && cat /etc/os-release"], ["Network addresses", "ip addr"], ["Listening ports", "ss -tlnp"], ["Free disk space", "df -h"], ["Failed services", "systemctl --failed"], ["Test the internet connection", "ping -c 4 1.1.1.1"]],
} as const;

export function TerminalView({ session, stats }: { session: RemoteSession; stats: SystemStats[] }) {
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_17rem]">
      <div className="min-w-0 space-y-4"><Shell session={session} /><Performance session={session} stats={stats} /></div>
      <Actions session={session} />
    </div>
  );
}

function Shell({ session }: { session: RemoteSession }) {
  const { device } = useSession(session);
  const { toast } = useFeedback();
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const [exited, setExited] = useState(false);
  const [run, setRun] = useState(0);
  const [elevated, setElevated] = useState(false);
  const past = useRef<{ lines: string[]; at: number }>({ lines: [], at: 0 });
  const type = (line: string) => session.terminal({ t: "data", data: `${line}\r` });

  useEffect(() => {
    let disposed = false;
    let stop = () => {};
    setExited(false);
    // Loaded on demand: xterm needs a browser, and most sessions never open a terminal.
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]).then(async ([{ Terminal }, { FitAddon }]) => {
      if (disposed) return;
      const t = new Terminal({ fontFamily: '"JetBrains Mono Variable", Consolas, monospace', fontSize: 13, cursorBlink: true, scrollback: 10_000, theme: { background: "#0c1322", foreground: "#e2e8f0", cursor: "#60a5fa", selectionBackground: "#2563eb88", yellow: "#fde047" } });
      const fit = new FitAddon();
      t.loadAddon(fit);
      t.open(box.current!);
      fit.fit();
      term.current = t;
      t.onData((data) => session.terminal({ t: "data", data }));
      t.onResize(({ cols, rows }) => session.terminal({ t: "resize", cols: Math.max(20, cols), rows: Math.max(5, rows) }));
      session.onTerminal = (m) => {
        if (m.t === "data") t.write(m.data);
        else {
          t.write(`\r\n[The shell ended with code ${m.code}]\r\n`);
          setExited(true);
        }
      };
      const watch = new ResizeObserver(() => fit.fit());
      watch.observe(box.current!);
      stop = () => {
        watch.disconnect();
        session.onTerminal = () => {};
        term.current = null;
        t.dispose();
      };
      await session.call("terminal.open", { cols: Math.max(20, t.cols), rows: Math.max(5, t.rows) }).catch((e: Error) => t.write(e.message));
    });
    return () => {
      disposed = true;
      stop();
    };
  }, [session, run]);

  function copy() {
    const t = term.current;
    if (!t) return;
    const lines: string[] = [];
    for (let i = 0; i < t.buffer.active.length; i++) lines.push(t.buffer.active.getLine(i)?.translateToString(true) ?? "");
    navigator.clipboard.writeText(t.getSelection() || lines.join("\n").trimEnd()).then(() => toast("Output copied."), () => toast("Your browser didn't allow copying.", "bad"));
  }
  return (
    <section className="rounded-xl border border-line bg-panel p-3">
      <header className="mb-3 flex flex-wrap items-center gap-2"><SquareTerminal size={18} className="ml-1" /><h2 className="mr-auto text-[15px] font-semibold">Remote Interactive Terminal</h2>
        {exited && <Button size="sm" variant="primary" icon={RotateCw} onClick={() => setRun(run + 1)}>New shell</Button>}
        <Button size="sm" icon={Trash2} onClick={() => term.current?.clear()}>Clear</Button><Button size="sm" icon={Copy} onClick={copy}>Copy Output</Button><Button size="sm" icon={Shield} onClick={() => setElevated(true)}>Run as Admin</Button>
        <span className="relative"><Code size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2" /><Select aria-label="Scripts" value="" className="w-28 !py-1 !pl-8 text-xs" onChange={(e) => type(e.target.value)}><option value="" disabled>Scripts</option>{SCRIPTS[device?.os ?? "linux"].map(([label, cmd]) => <option key={label} value={cmd}>{label}</option>)}</Select></span>
      </header>
      <div ref={box} data-testid="terminal" className="h-72 overflow-hidden rounded-md bg-[#0c1322] p-2" />
      <form className="mt-2.5 flex items-center gap-2 rounded-md border border-blue-hi bg-[#0c1322] px-3 font-mono focus-within:shadow-[0_0_0_2px_#2563eb66]" onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("line") as HTMLInputElement;
        type(input.value);
        if (input.value) past.current.lines.push(input.value);
        past.current.at = past.current.lines.length;
        input.value = "";
      }}><span aria-hidden className="text-dim">&gt;</span><input name="line" data-testid="command" aria-label="Command" autoComplete="off" spellCheck={false} autoCapitalize="off" className="min-w-0 flex-1 bg-transparent py-2 outline-none" onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const p = past.current;
        p.at = Math.max(0, Math.min(p.lines.length, p.at + (e.key === "ArrowUp" ? -1 : 1)));
        e.currentTarget.value = p.lines[p.at] ?? "";
      }} /></form>
      {elevated && <Elevated session={session} onClose={() => setElevated(false)} />}
    </section>
  );
}

function Elevated({ session, onClose }: { session: RemoteSession; onClose: () => void }) {
  const [output, setOutput] = useState<string | null>(null);
  const { busy, error, onSubmit } = useSubmit(async (d) => setOutput((await session.call("terminal.elevated", { command: String(d.get("command")) })).output || "(no output)"));
  return (
    <Modal title="Run one command as administrator" onClose={onClose} wide>
      <form onSubmit={onSubmit} className="space-y-4"><p className="text-dim">The remote computer shows its own administrator prompt first. {useSession(session).signInScreen ? "Approve it there, on the Desktop Control tab." : "Someone there has to approve it, as it can't be answered remotely."}</p><Input name="command" aria-label="Command" required className="font-mono" autoFocus autoComplete="off" />{error && <Alert>{error}</Alert>}{output && <pre className="max-h-72 overflow-auto rounded-md bg-page p-3 font-mono text-xs whitespace-pre-wrap">{output}</pre>}<Button type="submit" variant="primary" busy={busy} className="w-full">{busy ? "Waiting for approval there" : "Run"}</Button></form>
    </Modal>
  );
}

function Performance({ session, stats }: { session: RemoteSession; stats: SystemStats[] }) {
  const s = stats.at(-1);
  const times = stats.map((x) => x.at);
  const bps = (v: number) => (v >= 125 ? `${((v * 8) / 1e6).toFixed(1)} Mbps` : "0 Mbps");
  const disk = (v: number) => `${formatBytes(v)}/s`;
  const cpu = [{ name: "Used", color: SERIES.in, values: stats.map((x) => x.cpu) }];
  const io = [{ name: "Read", color: SERIES.in, values: stats.map((x) => x.diskRead) }, { name: "Written", color: SERIES.out, values: stats.map((x) => x.diskWrite) }];
  const net = [{ name: "Received", color: SERIES.in, values: stats.map((x) => x.netDown) }, { name: "Sent", color: SERIES.out, values: stats.map((x) => x.netUp) }];
  const tile = "rounded-lg border border-line bg-[#1a2536] p-3";
  const head = "mb-2 flex items-center gap-2 font-medium [&>svg]:text-dim [&>span]:ml-auto [&>span]:font-semibold";
  const used = s ? (100 * s.memUsed) / s.memTotal : 0;
  return (
    <Card title={<span className="flex items-center gap-2"><Activity size={17} />System Performance & Processes</span>}>
      <div className="space-y-4 p-4">
        {s ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className={tile}><h3 className={head}><Cpu size={16} />CPU<span>{s.cpu.toFixed(0)}%</span></h3><Sparkline label="Processor use" series={cpu} times={times} max={100} format={(v) => `${v.toFixed(0)}%`} /><p className="mt-1.5 truncate text-xs text-dim" title={s.cpuModel}>{s.cpuModel}</p></div>
            <div className={tile}><h3 className={head}><MemoryStick size={16} />Memory<span>{used.toFixed(0)}%</span></h3><p className="mt-5 mb-2 text-xs"><b className="font-semibold">{formatBytes(s.memUsed)}</b> <span className="text-dim">/ {formatBytes(s.memTotal)}</span></p><div role="meter" aria-label="Memory used" aria-valuenow={Math.round(used)} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-field"><div className="h-full rounded-full" style={{ width: `${used}%`, background: SERIES.in }} /></div></div>
            <div className={tile}><h3 className={head}><HardDrive size={16} />Disk{s.diskRead !== null && <span>{disk((s.diskRead ?? 0) + (s.diskWrite ?? 0))}</span>}</h3>{s.diskRead === null ? <p className="py-5 text-xs text-dim">Not reported by this computer</p> : <><Sparkline label="Disk activity" series={io} times={times} format={disk} /><Legend series={io} /></>}</div>
            <div className={tile}><h3 className={head}><Wifi size={16} />Network<span>{bps(s.netDown + s.netUp)}</span></h3><Sparkline label="Network traffic" series={net} times={times} format={bps} /><Legend series={net} /></div>
          </div>
        ) : <p className="text-dim">Reading performance...</p>}
        <ProcessTable session={session} limit={8} />
      </div>
    </Card>
  );
}

function Actions({ session }: { session: RemoteSession }) {
  const act = useSystemAction(session);
  const { stats, device } = useSession(session);
  const [busy, setBusy] = useState<SystemAction | null>(null);
  const list: [SystemAction, string, typeof Globe][] = [["restart", "Restart Remote Host", RefreshCw], ...(device?.os === "windows" ? [["safe_mode", "Safe Mode Reboot", Shield] as [SystemAction, string, typeof Globe]] : []), ["flush_dns", "Flush DNS", Globe], ["check_updates", "Check OS Updates", RefreshCw], ["report", "Generate Diagnostic Report", FileText]];
  const good = (stats.rttMs ?? 0) < 100 && stats.lossPct < 2;
  return (
    <aside className="self-start rounded-xl border border-line bg-panel p-4"><h2 className="mb-3 flex items-center gap-2 text-[15px] font-semibold"><Wrench size={16} />Quick System Actions</h2>
      <div className="grid gap-2 border-b border-line pb-4 sm:max-xl:grid-cols-2">{list.map(([id, label, icon]) => <Button key={id} icon={icon} busy={busy === id} className="!justify-start !px-3 !py-1.5" onClick={async () => { setBusy(id); await act(id); setBusy(null); }}>{label}</Button>)}</div>
      <div className={cx("mt-4 rounded-lg border p-3", good ? "border-green-800 bg-green-950/50" : "border-amber-800 bg-amber-950/50")}><p className="flex items-center gap-2 font-medium"><Signal size={15} className={good ? "text-ok" : "text-warn"} />{good ? "Good connection" : "Slow connection"}</p><p className="mt-1 text-xs text-slate-300">Latency: <b className="font-semibold">{stats.rttMs ?? "-"}ms</b> &nbsp;|&nbsp; Packet loss: <b className="font-semibold">{stats.lossPct.toFixed(1)}%</b></p></div>
    </aside>
  );
}
