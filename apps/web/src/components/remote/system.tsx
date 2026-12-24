"use client";
import { useMemo, useState } from "react";
import { CircleX, RefreshCw, RotateCw, Search } from "lucide-react";
import { formatBytes, type ProcessInfo } from "@remotemorrow/protocol";
import { stamp } from "@/lib/api";
import type { RemoteSession } from "@/lib/remote/session";
import { Alert, Badge, Button, Card, cx, Input, Select, Spinner, Table, useFeedback } from "../ui";
import { errorToast } from "./desktop";
import { useRemote, useSession } from "./hooks";

export function ProcessTable({ session, limit, query = "" }: { session: RemoteSession; limit?: number; query?: string }) {
  const { data, error, reload } = useRemote(session, "process.list", undefined, { every: 4000 });
  const { toast, confirm } = useFeedback();
  const [sort, setSort] = useState<"cpu" | "mem" | "name">("cpu");
  const rows = useMemo(() => {
    const needle = query.toLowerCase();
    return (data ?? []).filter((p) => !needle || p.name.toLowerCase().includes(needle) || String(p.pid) === needle || p.user.toLowerCase().includes(needle)).sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : b[sort] - a[sort])).slice(0, limit ?? 300);
  }, [data, query, sort, limit]);
  async function run(p: ProcessInfo, method: "process.end" | "process.restart") {
    const restart = method === "process.restart";
    if (!(await confirm({ title: `${restart ? "Restart" : "End"} ${p.name}?`, body: "Unsaved work in it is lost.", confirm: restart ? "Restart" : "End process", danger: true }))) return;
    await session.call(method, { pid: p.pid }).then(() => toast(`${p.name} was ${restart ? "restarted" : "ended"}.`), errorToast(toast));
    void reload();
  }
  if (error && !data) return <Alert>{error}</Alert>;
  if (!data) return <Spinner label="Reading processes" />;
  const by = (key: typeof sort, label: string) => <button type="button" aria-pressed={sort === key} onClick={() => setSort(key)} className={cx("hover:text-white", sort === key && "text-white")}>{label}{sort === key && " ↓"}</button>;
  return (
    <Table head={[by("name", "Process Name"), "PID", by("cpu", "CPU %"), by("mem", "Memory"), "User", <span key="a" className="block text-right">Actions</span>]}>
      {rows.map((p) => (
        <tr key={p.pid}><td className="max-w-64 truncate font-medium" title={p.name}>{p.name}</td><td className="tabular-nums">{p.pid}</td><td className="tabular-nums">{p.cpu.toFixed(1)}%</td><td className="tabular-nums">{formatBytes(p.mem)}</td><td>{p.user || <span className="text-dim" title="Runs under another account">-</span>}</td>
          <td><span className="flex justify-end gap-2"><Button size="sm" icon={CircleX} onClick={() => run(p, "process.end")}>End Process</Button><Button size="sm" icon={RotateCw} disabled={!p.restartable} onClick={() => run(p, "process.restart")}>Restart</Button></span></td></tr>
      ))}
    </Table>
  );
}

export function Processes({ session }: { session: RemoteSession }) {
  const [q, setQ] = useState("");
  return <Card title="Processes" className="mx-auto max-w-6xl" actions={<label className="relative"><Search size={15} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-dim" /><Input type="search" aria-label="Search processes" placeholder="Name, PID or user" className="!w-60 !py-1.5 !pl-8" value={q} onChange={(e) => setQ(e.target.value)} /></label>}><div className="p-4"><ProcessTable session={session} query={q} /></div></Card>;
}

export function Specs({ session }: { session: RemoteSession }) {
  const { data, error, reload } = useRemote(session, "specs.get", undefined);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <Spinner label="Reading hardware details" />;
  return (
    <div className="mx-auto max-w-6xl"><div className="mb-4 flex justify-between"><h2 className="text-base font-semibold">System Specs</h2><Button size="sm" icon={RefreshCw} onClick={reload}>Refresh</Button></div>
      <div className="grid gap-4 md:grid-cols-2">{data.map((s) => <Card key={s.title} title={s.title}><dl className="space-y-2 p-5 pt-3">{s.rows.map(([k, v], i) => <div key={i} className="flex justify-between gap-6"><dt className="shrink-0 text-dim">{k}</dt><dd className="min-w-0 text-right break-words">{v}</dd></div>)}</dl></Card>)}</div></div>
  );
}

const LEVEL = { critical: "bad", error: "bad", warning: "warn", info: "dim" } as const;
export function EventLogs({ session }: { session: RemoteSession }) {
  const { device } = useSession(session);
  const [log, setLog] = useState<"system" | "application">("system");
  const [problems, setProblems] = useState(false);
  const { data, error, reload } = useRemote(session, "events.list", { log });
  const rows = data?.filter((e) => !problems || e.level !== "info");
  return (
    <Card title={`Event Logs from ${device?.name}`} className="mx-auto max-w-6xl" actions={<div className="flex gap-2"><Select aria-label="Log" value={log} onChange={(e) => setLog(e.target.value as typeof log)}><option value="system">System</option><option value="application">Application</option></Select><Select aria-label="Level" value={problems ? "1" : ""} onChange={(e) => setProblems(!!e.target.value)}><option value="">All levels</option><option value="1">Warnings and errors</option></Select><Button size="sm" icon={RefreshCw} onClick={reload}>Refresh</Button></div>}>
      <div className="p-4">{error ? <Alert>{error}</Alert> : !rows ? <Spinner label="Reading the log" /> : <Table head={["Time", "Level", "Source", "ID", "Message"]}>{rows.map((e, i) => <tr key={i} className="align-top"><td className="whitespace-nowrap tabular-nums">{stamp(e.time)}</td><td><Badge tone={LEVEL[e.level]}>{e.level[0]!.toUpperCase() + e.level.slice(1)}</Badge></td><td className="max-w-48 break-words">{e.source}</td><td>{e.id}</td><td className="max-w-xl"><p className="line-clamp-3 text-xs break-words whitespace-pre-wrap" title={e.message}>{e.message}</p></td></tr>)}</Table>}</div>
    </Card>
  );
}
