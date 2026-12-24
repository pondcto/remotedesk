"use client";
import { useEffect, useRef, useState } from "react";
import { Globe, MemoryStick, Send, Wifi, X } from "lucide-react";
import { formatBytes, type SystemStats } from "@remotemorrow/protocol";
import type { RemoteSession } from "@/lib/remote/session";
import { cx, IconButton } from "../ui";
import { TransferList } from "./files";
import { useSession } from "./hooks";

const TABS = [["chat", "Chat"], ["files", "File Queue"], ["stats", "System Stats"], ["logs", "Active Logs"]] as const;
const rate = (bytes: number) => `${((bytes * 8) / 1e6).toFixed(1)} Mbps`;

export function SidePanel({ session, stats, onClose }: { session: RemoteSession; stats: SystemStats[]; onClose: () => void }) {
  const { chat, log, stats: link, device } = useSession(session);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("chat");
  const [read, setRead] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const s = stats.at(-1);
  const unread = tab === "chat" ? 0 : chat.length - read;
  useEffect(() => {
    if (tab === "chat") setRead(chat.length);
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat.length, log.length, tab]);
  const rows: [string, string][] = [
    ["Round trip", link.rttMs === null ? "-" : `${link.rttMs} ms`], ["Packet loss", `${link.lossPct.toFixed(1)}%`], ["Picture", link.width ? `${link.width} x ${link.height}, ${link.fps} fps` : "-"], ["Traffic", `${link.mbps.toFixed(1)} Mbps`], ["Route", link.route ?? "-"],
    ...(s ? [["Processor", `${s.cpu.toFixed(0)}% of ${s.cpuCores} threads`], ["Memory", `${formatBytes(s.memUsed)} of ${formatBytes(s.memTotal)}`], ["Network", `${rate(s.netDown)} in, ${rate(s.netUp)} out`]] as [string, string][] : []),
  ];
  return (
    <aside aria-label="Session utility" className="flex w-72 shrink-0 flex-col border-l border-white/10 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:bg-stage">
      <header className="flex items-center justify-between py-2.5 pr-2 pl-3.5"><h2 className="font-semibold">Session Utility</h2><IconButton icon={X} label="Close panel" onClick={onClose} /></header>
      <div role="tablist" aria-label="Session utility" className="mx-3 flex justify-between rounded-md bg-stage-2 p-0.5 text-[11px] whitespace-nowrap">{TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cx("rounded px-1.5 py-1.5", tab === id ? "bg-white/15 font-medium" : "text-dim hover:text-ink")}>{label}{id === "chat" && unread > 0 && <span className="ml-1 rounded-full bg-blue px-1.5 text-white">{unread}</span>}</button>)}</div>
      <div className="mt-3 min-h-0 flex-1 overflow-y-auto border-t border-white/10 px-3.5 py-3">
        {tab === "chat" && (chat.length ? <ul className="space-y-3">{chat.map((c) => <li key={c.id} className={cx("flex flex-col", c.mine && "items-end")}><span className="mb-1 text-xs text-dim">{c.mine ? "You" : c.from}</span><span className={cx("max-w-[90%] rounded-lg px-2.5 py-1.5 break-words whitespace-pre-wrap", c.mine ? "bg-blue-950" : "bg-stage-2")}>{c.text}</span></li>)}</ul> : <p className="pt-6 text-center text-dim">Messages appear in RemoteMorrow Host on {device?.name}.</p>)}
        {tab === "files" && <TransferList session={session} compact />}
        {tab === "stats" && <dl className="space-y-2.5 text-[13px]">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-dim">{k}</dt><dd className="text-right">{v}</dd></div>)}</dl>}
        {tab === "logs" && <ol className="space-y-2 text-xs">{log.map((l, i) => <li key={i} className="flex gap-2.5"><time className="text-dim tabular-nums">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</time><span className="min-w-0 break-words">{l.text}</span></li>)}</ol>}
        <div ref={end} />
      </div>
      {tab === "chat" && (
        <form className="border-t border-white/10 p-3" onSubmit={(e) => { e.preventDefault(); const input = e.currentTarget.elements.namedItem("text") as HTMLInputElement; if (input.value.trim()) session.chat(input.value.trim()); input.value = ""; }}>
          <div className="flex items-center rounded-md border border-white/20 bg-stage-2 pr-1 focus-within:border-blue-hi"><input name="text" aria-label="Message" placeholder="Type a message..." maxLength={2000} autoComplete="off" className="min-w-0 flex-1 bg-transparent px-3 py-2 outline-none placeholder:text-slate-500" /><IconButton type="submit" icon={Send} label="Send" className="!text-blue-400" /></div>
        </form>
      )}
      {s && <div className="border-t border-white/10 p-3"><h3 className="mb-2 font-semibold">Quick Stats</h3><dl className="space-y-px overflow-hidden rounded-md [&>div]:flex [&>div]:items-center [&>div]:gap-2 [&>div]:bg-stage-2 [&>div]:px-2.5 [&>div]:py-1.5 [&_dd]:ml-auto [&_dd]:font-semibold [&_dt]:text-dim [&_svg]:text-dim"><div><Globe size={14} /><dt>Remote CPU</dt><dd>{s.cpu.toFixed(0)}%</dd></div><div><MemoryStick size={14} /><dt>Remote RAM</dt><dd>{((100 * s.memUsed) / s.memTotal).toFixed(0)}%</dd></div><div><Wifi size={14} /><dt>Network</dt><dd>{rate(s.netDown + s.netUp)}</dd></div></dl></div>}
    </aside>
  );
}
