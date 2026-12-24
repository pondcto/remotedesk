"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, Check, CircleCheck, Download, File as FileIcon, Folder, FolderOpen, FolderPlus, FolderSync, HardDrive, Laptop, Monitor, Pause, Pencil, Play, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { formatBytes, type DirListing, type Place } from "@remotemorrow/protocol";
import { message } from "@/lib/api";
import type { RemoteSession } from "@/lib/remote/session";
import { blobSink, handleSink, type Sink } from "@/lib/remote/transfers";
import { Alert, Button, cx, Empty, IconButton, Input, Modal, Spinner, useFeedback, useSubmit } from "../ui";
import { useSession, useTransfers } from "./hooks";

interface Entry { name: string; dir: boolean; size: number; modified: number }
const MAX_FILES = 5000;

const when = (ms: number) => {
  if (!ms) return "";
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  return today ? `Today ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
};
const kind = (e: Entry) => (e.dir ? "Folder" : /\.([^.]{1,8})$/.test(e.name) ? `${e.name.split(".").at(-1)!.toUpperCase()} File` : "File");

function EntryTable({ entries, selected, onSelect, onOpen, label, empty }: { entries: Entry[]; selected: Set<string>; onSelect: (names: Set<string>) => void; onOpen: (e: Entry) => void; label: string; empty: ReactNode }) {
  const anchor = useRef<string | null>(null);
  const click = (e: Entry, ev: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    if (ev.shiftKey && anchor.current) {
      const names = entries.map((x) => x.name), [a, b] = [names.indexOf(anchor.current), names.indexOf(e.name)].sort((x, y) => x - y) as [number, number];
      return onSelect(new Set(names.slice(Math.max(0, a), b + 1)));
    }
    anchor.current = e.name;
    if (!ev.ctrlKey && !ev.metaKey) return onSelect(new Set([e.name]));
    const next = new Set(selected);
    if (!next.delete(e.name)) next.add(e.name);
    onSelect(next);
  };
  if (!entries.length) return <>{empty}</>;
  return (
    <table aria-label={label} className="w-full table-fixed text-left">
      <thead className="sticky top-0 z-10 bg-panel-2 text-xs"><tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-semibold"><th>Name</th><th className="w-22 text-right">Size</th><th className="w-34 max-sm:hidden">Date Modified</th><th className="w-24 max-[1700px]:hidden">Type</th></tr></thead>
      <tbody>{entries.map((e) => (
        <tr key={e.name} tabIndex={0} aria-selected={selected.has(e.name)} onClick={(ev) => click(e, ev)} onDoubleClick={() => onOpen(e)} onKeyDown={(ev) => { if (ev.key === "Enter") onOpen(e); if (ev.key === " ") { ev.preventDefault(); click(e, { ctrlKey: true, metaKey: false, shiftKey: false }); } }}
          className={cx("cursor-default border-b border-line/60 outline-offset-[-2px] select-none [&>td]:truncate [&>td]:px-3 [&>td]:py-2", selected.has(e.name) ? "bg-blue-900/50" : "hover:bg-panel-2/60")}>
          <td title={e.name}>{e.dir ? <Folder size={16} className="mr-2 inline fill-sky-400 text-sky-400" /> : <FileIcon size={16} className="mr-2 inline text-dim" />}{e.name}</td><td className="text-right text-dim">{e.dir ? "" : formatBytes(e.size)}</td><td className="text-dim max-sm:hidden">{when(e.modified)}</td><td className="text-dim max-[1700px]:hidden">{kind(e)}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

function Pane({ icon, title, subtitle, path, onBack, onUp, onGo, side, footer, children }: { icon: ReactNode; title: string; subtitle: string; path: string; onBack?: () => void; onUp?: () => void; onGo?: (path: string) => void; side: ReactNode; footer: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex h-[27rem] min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-panel">
      <header className="flex items-center gap-2 border-b border-line px-3.5 py-2.5"><span className="text-blue-400">{icon}</span><h2 className="truncate text-xs font-semibold tracking-wide">{title} <span className="font-normal tracking-normal text-dim">({subtitle})</span></h2></header>
      <form key={path} className="flex items-center gap-1.5 border-b border-line p-2.5" onSubmit={(e) => { e.preventDefault(); onGo?.(String(new FormData(e.currentTarget).get("path"))); }}><IconButton icon={ArrowLeft} label="Back" disabled={!onBack} onClick={onBack} className="bg-field/60" /><IconButton icon={ArrowUp} label="Parent folder" disabled={!onUp} onClick={onUp} className="bg-field/60" /><Input name="path" aria-label="Folder path" defaultValue={path} readOnly={!onGo} spellCheck={false} className="!py-1.5" /></form>
      <div className="flex min-h-0 flex-1"><div className="w-32 shrink-0 overflow-y-auto border-r border-line p-1.5 max-md:hidden">{side}</div><div className="min-w-0 flex-1 overflow-y-auto">{children}</div></div>
      <footer className="flex flex-wrap items-center gap-1.5 border-t border-line p-2.5">{footer}</footer>
    </section>
  );
}
const SideItem = ({ icon: Icon, children, active, onClick }: { icon: typeof Folder; children: string; active?: boolean; onClick: () => void }) => <button type="button" title={children} onClick={onClick} className={cx("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left", active ? "bg-blue-900/50" : "hover:bg-panel-2")}><Icon size={15} className="shrink-0 text-sky-400" /><span className="truncate">{children}</span></button>;

export function Files({ session, visible }: { session: RemoteSession; visible: boolean }) {
  const { device, stats } = useSession(session);
  const transfers = useTransfers(session);
  const { toast, confirm } = useFeedback();
  const canPick = typeof window !== "undefined" && "showDirectoryPicker" in window;

  // ---- this computer: a folder the person chose --------------------------------------------

  const [trail, setTrail] = useState<FileSystemDirectoryHandle[]>([]);
  const [local, setLocal] = useState<Entry[]>([]);
  const [localSel, setLocalSel] = useState(new Set<string>());
  const here = trail.at(-1);
  const loadLocal = useCallback(async () => {
    if (!here) return setLocal([]);
    const out: Entry[] = [];
    try {
      for await (const [name, h] of here.entries()) {
        if (out.length >= MAX_FILES) break;
        const f = h.kind === "file" ? await (h as FileSystemFileHandle).getFile().catch(() => null) : null;
        out.push({ name, dir: h.kind === "directory", size: f?.size ?? 0, modified: f?.lastModified ?? 0 });
      }
    } catch (e) {
      toast(message(e), "bad");
    }
    setLocal(out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true })));
  }, [here, toast]);
  useEffect(() => { setLocalSel(new Set()); void loadLocal(); }, [loadLocal]);
  const pick = () => showDirectoryPicker({ mode: "readwrite" }).then((h) => setTrail([h]), (e) => { if (e.name !== "AbortError") toast(message(e), "bad"); });

  // ---- the remote computer -----------------------------------------------------------------

  const [places, setPlaces] = useState<{ home: string; places: Place[] } | null>(null);
  const [remote, setRemote] = useState<DirListing | null>(null);
  const [back, setBack] = useState<string[]>([]);
  const [remoteSel, setRemoteSel] = useState(new Set<string>());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const open = useCallback(async (path: string, options: { from?: string; quiet?: boolean } = {}) => {
    if (!options.quiet) setLoading(true);
    try {
      const listing = await session.call("fs.list", { path });
      setRemote(listing);
      setError("");
      if (!options.quiet) setRemoteSel(new Set());
      if (options.from) setBack((b) => [...b.slice(-49), options.from!]);
    } catch (e) {
      if (!options.quiet) setError(message(e));
    } finally {
      setLoading(false);
    }
  }, [session]);
  const started = useRef(false);
  useEffect(() => {
    if (!visible || started.current) return;
    started.current = true;
    session.call("fs.places").then((p) => { setPlaces(p); void open(p.home); }, (e) => setError(message(e)));
  }, [visible, session, open]);
  const go = (path: string) => void open(path, { from: remote?.path });
  const windows = device?.os === "windows";
  const join = (dir: string, name: string) => (/[\\/]$/.test(dir) ? dir + name : dir + (windows ? "\\" : "/") + name);

  const current = useRef({ remote, loadLocal, open });
  current.current = { remote, loadLocal, open };
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    session.transfers.onSettled = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { const c = current.current; void c.loadLocal(); if (c.remote) void c.open(c.remote.path, { quiet: true }); }, 400);
    };
    return () => clearTimeout(timer);
  }, [session]);

  // ---- copying -----------------------------------------------------------------------------

  async function sendFolder(dir: FileSystemDirectoryHandle, into: string, budget: { left: number }) {
    const target = join(into, dir.name);
    await session.call("fs.mkdir", { path: target }).catch((e: Error) => { if (!/already exists/.test(e.message)) throw e; });
    for await (const h of dir.values()) {
      if (--budget.left < 0) throw new Error(`Only the first ${MAX_FILES} files were added. Send large folders as a ZIP file.`);
      if (h.kind === "directory") await sendFolder(h as FileSystemDirectoryHandle, target, budget);
      else session.transfers.upload(await (h as FileSystemFileHandle).getFile(), target);
    }
  }
  async function send(names: string[]) {
    if (!here || !remote) return;
    const budget = { left: MAX_FILES };
    try {
      for (const name of names) {
        if (local.find((e) => e.name === name)?.dir) await sendFolder(await here.getDirectoryHandle(name), remote.path, budget);
        else session.transfers.upload(await (await here.getFileHandle(name)).getFile(), remote.path);
      }
    } catch (e) {
      toast(message(e), "bad");
    }
  }
  async function fetchFolder(path: string, name: string, into: FileSystemDirectoryHandle, budget: { left: number }) {
    const dir = await into.getDirectoryHandle(name, { create: true });
    for (const e of (await session.call("fs.list", { path })).entries) {
      if (--budget.left < 0) throw new Error(`Only the first ${MAX_FILES} files were added.`);
      const child = join(path, e.name);
      if (e.dir) await fetchFolder(child, e.name, dir, budget);
      else session.transfers.download(child, e.name, e.size, (overwrite) => handleSink(dir, e.name, overwrite));
    }
  }
  async function receive(names: string[]) {
    if (!remote) return;
    const budget = { left: MAX_FILES };
    try {
      for (const name of names) {
        const e = remote.entries.find((x) => x.name === name)!, path = join(remote.path, name);
        const sink = (overwrite: boolean): Promise<Sink> => (here ? handleSink(here, name, overwrite) : blobSink(name));
        if (!e.dir) session.transfers.download(path, name, e.size, sink);
        else if (here) await fetchFolder(path, name, here, budget);
        else toast("Choose a folder on this computer first to copy whole folders.", "bad");
      }
    } catch (e) {
      toast(message(e), "bad");
    }
  }
  async function sync() {
    if (!here || !remote) return;
    const lower = (list: Entry[]) => new Set(list.map((e) => e.name.toLowerCase()));
    const there = lower(remote.entries), mine = lower(local);
    const up = local.filter((e) => !e.dir && !there.has(e.name.toLowerCase())).map((e) => e.name), down = remote.entries.filter((e) => !e.dir && !mine.has(e.name.toLowerCase())).map((e) => e.name);
    if (!up.length && !down.length) return toast("Both folders already have the same files.");
    if (!(await confirm({ title: "Copy what's missing?", body: `${up.length} file${up.length === 1 ? "" : "s"} to ${device?.name} and ${down.length} to this computer. Files that exist on both sides, and subfolders, are left alone.`, confirm: "Copy" }))) return;
    await send(up);
    await receive(down);
  }

  // ---- everything else ---------------------------------------------------------------------

  const [q, setQ] = useState("");
  const [naming, setNaming] = useState<{ title: string; value: string; run: (name: string) => Promise<unknown> } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const filter = useMemo(() => (list: Entry[]) => (q ? list.filter((e) => e.name.toLowerCase().includes(q.toLowerCase())) : list), [q]);
  const refreshRemote = () => remote && open(remote.path, { quiet: true });
  const one = remoteSel.size === 1 ? [...remoteSel][0]! : null;
  async function remove() {
    const names = [...remoteSel];
    if (!(await confirm({ title: `Delete ${names.length === 1 ? names[0] : `${names.length} items`}?`, body: `Moved to the recycle bin on ${device?.name}.`, confirm: "Delete", danger: true }))) return;
    for (const n of names) await session.call("fs.delete", { path: join(remote!.path, n) }).catch((e) => toast(`${n}: ${message(e)}`, "bad"));
    setRemoteSel(new Set());
    void refreshRemote();
  }
  const running = transfers.filter((t) => t.state === "active"), waiting = transfers.filter((t) => ["active", "queued", "paused"].includes(t.state));
  const now = running[0];
  const speed = running.reduce((n, t) => n + t.speed, 0);
  const uploadFiles = (files: Iterable<File>) => { if (remote) for (const f of files) session.transfers.upload(f, remote.path); };

  return (
    <div className="mx-auto max-w-[110rem] space-y-4 p-4">
      <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-blue-800/70 bg-blue-950/60 px-4 py-2.5 [&>span+span]:border-l [&>span+span]:border-blue-700 [&>span+span]:pl-3"><CircleCheck size={16} className="text-ok" /><span>Connected to {device?.name}</span><span>Speed: {formatBytes(speed)}/s</span><span>Encrypted{stats.route && `, ${stats.route}`}</span><span>Queue: {waiting.length} file{waiting.length === 1 ? "" : "s"} remaining</span></p>
      <div className="grid items-center gap-4 xl:grid-cols-[1fr_10.5rem_1fr]">
        <Pane icon={<Laptop size={17} />} title="LOCAL COMPUTER" subtitle="This Device" path={trail.length ? `${trail.map((h) => h.name).join("/")}/` : ""} onUp={trail.length > 1 ? () => setTrail(trail.slice(0, -1)) : undefined}
          side={trail.map((h, i) => <SideItem key={i} icon={i === trail.length - 1 ? FolderOpen : Folder} active={i === trail.length - 1} onClick={() => setTrail(trail.slice(0, i + 1))}>{h.name}</SideItem>)}
          footer={<>
            <Button size="sm" icon={FolderPlus} disabled={!here} onClick={() => setNaming({ title: "New folder on this computer", value: "", run: async (n) => { await here!.getDirectoryHandle(n, { create: true }); void loadLocal(); } })}>New Folder</Button>
            <Button size="sm" icon={Upload} disabled={!remote} onClick={() => fileInput.current!.click()}>Upload</Button><Button size="sm" icon={Download} disabled={!remoteSel.size} onClick={() => receive([...remoteSel])}>Download</Button>
            <Button size="sm" icon={FolderSync} disabled={!here || !remote} onClick={sync}>Sync</Button>{canPick && <Button size="sm" icon={FolderOpen} onClick={pick}>{here ? "Change" : "Choose"}</Button>}
            <input ref={fileInput} type="file" multiple hidden data-testid="upload-input" onChange={(e) => { uploadFiles(e.target.files ?? []); e.target.value = ""; }} />
          </>}>
          {here ? <EntryTable label="Files on this computer" entries={filter(local)} selected={localSel} onSelect={setLocalSel} onOpen={(e) => (e.dir ? here.getDirectoryHandle(e.name).then((h) => setTrail([...trail, h]), (x) => toast(message(x), "bad")) : void send([e.name]))} empty={<p className="p-8 text-center text-dim">{q ? "Nothing matches." : "This folder is empty."}</p>} />
            : <Empty icon={FolderOpen} title={canPick ? "Choose a folder to work with" : "Drop files here to send them"}>{canPick ? <><p className="mb-3">The browser asks you which folder this page may use. It can&apos;t see anything else.</p><Button variant="primary" onClick={pick}>Choose folder</Button></> : <p>This browser can&apos;t open folders. Use Upload to send files. Downloads go to your Downloads folder. Chrome and Edge can do both side by side.</p>}</Empty>}
        </Pane>
        <div className="flex flex-col gap-3 max-xl:flex-row max-xl:*:flex-1">
          <Button variant="blue" disabled={!localSel.size || !remote} onClick={() => send([...localSel])}>Transfer to Remote <ArrowRight size={16} /></Button><Button disabled={!remoteSel.size} onClick={() => receive([...remoteSel])}><ArrowLeft size={16} />Transfer to Local</Button>
          <label className="relative xl:mt-2"><Search size={15} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-dim" /><Input type="search" aria-label="Search both folders" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="!py-1.5 !pl-8" /></label>
          {now && <div className="rounded-lg border border-line bg-panel p-3 text-xs max-xl:hidden"><p className="truncate" title={now.name}>{now.name}</p><Bar value={now.size ? now.done / now.size : 0} /><p className="mt-1.5 text-dim">{now.size ? Math.floor((100 * now.done) / now.size) : 0}% of {formatBytes(now.size)}{now.speed > 0 && `, ${Math.ceil((now.size - now.done) / now.speed)}s left`}</p></div>}
        </div>
        <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); uploadFiles(e.dataTransfer.files); }}>
          <Pane icon={<Monitor size={17} />} title="REMOTE COMPUTER" subtitle={`${device?.name} - ${device?.osVersion}`} path={remote?.path ?? ""} onGo={go} onBack={back.length ? () => { void open(back.at(-1)!); setBack(back.slice(0, -1)); } : undefined} onUp={remote?.parent ? () => go(remote.parent!) : undefined}
            side={<><p className="px-2 pb-1 text-xs text-dim">Places</p>{places?.places.map((p) => <SideItem key={p.path} icon={/^Drive|^Computer/.test(p.name) ? HardDrive : Folder} active={p.path === remote?.path} onClick={() => go(p.path)}>{p.name}</SideItem>)}</>}
            footer={<><Button size="sm" icon={FolderPlus} disabled={!remote} onClick={() => setNaming({ title: `New folder on ${device?.name}`, value: "", run: async (n) => { await session.call("fs.mkdir", { path: join(remote!.path, n) }); void refreshRemote(); } })}>New Folder</Button>
              <Button size="sm" icon={Pencil} disabled={!one} onClick={() => setNaming({ title: `Rename ${one}`, value: one!, run: async (n) => { await session.call("fs.rename", { path: join(remote!.path, one!), name: n }); setRemoteSel(new Set()); void refreshRemote(); } })}>Rename</Button><Button size="sm" icon={Trash2} disabled={!remoteSel.size} onClick={remove}>Delete</Button><IconButton icon={RefreshCw} label="Refresh" className="ml-auto !size-7" onClick={() => remote && open(remote.path)} /></>}>
            {error && <div className="p-3"><Alert>{error}</Alert></div>}
            {!remote ? !error && <Spinner /> : <div className={cx(loading && "opacity-50")}><EntryTable label="Files on the remote computer" entries={filter(remote.entries)} selected={remoteSel} onSelect={setRemoteSel} onOpen={(e) => (e.dir ? go(join(remote.path, e.name)) : void receive([e.name]))} empty={<p className="p-8 text-center text-dim">{q ? "Nothing matches." : "This folder is empty. Drop files here to send them."}</p>} />{remote.truncated && <p className="p-3 text-center text-xs text-dim">Showing the first 5,000 items.</p>}</div>}
          </Pane>
        </div>
      </div>
      <section className="rounded-xl border border-line bg-panel"><header className="flex items-center justify-between border-b border-line px-4 py-2.5"><h2 className="font-semibold">Transfer Status Queue</h2><Button size="sm" variant="ghost" disabled={transfers.length === waiting.length} onClick={() => session.transfers.clearFinished()}>Clear finished</Button></header><div className="px-4 py-2"><TransferList session={session} /></div></section>
      {naming && <Naming {...naming} onClose={() => setNaming(null)} />}
    </div>
  );
}

function Naming({ title, value, run, onClose }: { title: string; value: string; run: (name: string) => Promise<unknown>; onClose: () => void }) {
  const { busy, error, onSubmit } = useSubmit(async (d) => { await run(String(d.get("name")).trim()); onClose(); });
  return <Modal title={title} onClose={onClose}><form onSubmit={onSubmit} className="space-y-4"><Input name="name" aria-label="Name" defaultValue={value} required maxLength={255} autoFocus onFocus={(e) => e.target.setSelectionRange(0, value.lastIndexOf(".") > 0 ? value.lastIndexOf(".") : value.length)} />{error && <Alert>{error}</Alert>}<Button type="submit" variant="primary" className="w-full" busy={busy}>Save</Button></form></Modal>;
}

const Bar = ({ value }: { value: number }) => <div role="progressbar" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-field"><div className="h-full rounded-full bg-blue-hi" style={{ width: `${Math.min(100, value * 100)}%` }} /></div>;

export function TransferList({ session, compact }: { session: RemoteSession; compact?: boolean }) {
  const list = useTransfers(session);
  const { transfers } = session;
  if (!list.length) return <p className={cx("text-center text-dim", compact ? "pt-6" : "py-5")}>Files you copy appear here.</p>;
  const label = { queued: "Waiting", active: "", paused: "Paused", done: "Done", exists: "Already exists", failed: "Failed", cancelled: "Cancelled" };
  return (
    <ul className="divide-y divide-line">
      {[...list].reverse().slice(0, 200).map((t) => (
        <li key={t.id} data-state={t.state} data-name={t.name} className="flex items-center gap-3 py-2.5">
          <div className="min-w-0 flex-1"><div className="flex justify-between gap-3"><span className="truncate" title={t.name}>{t.direction === "to_remote" ? "↑" : "↓"} {t.name}</span><span className={cx("shrink-0 text-xs", t.state === "failed" ? "text-bad" : "text-dim")}>{t.state === "active" ? `${formatBytes(t.speed)}/s` : label[t.state]}</span></div>
            {["active", "paused", "queued"].includes(t.state) && <Bar value={t.size ? t.done / t.size : 0} />}{t.error && <p className="mt-0.5 text-xs text-bad">{t.error}</p>}</div>
          {t.state === "done" && <Check size={17} className="text-ok" />}{t.state === "exists" && <Button size="sm" onClick={() => transfers.overwrite(t.id)}>Replace</Button>}
          {t.state === "active" && <IconButton icon={Pause} label={`Pause ${t.name}`} className="!size-7 bg-field/60" onClick={() => transfers.pause(t.id, true)} />}{t.state === "paused" && <IconButton icon={Play} label={`Resume ${t.name}`} className="!size-7 bg-field/60" onClick={() => transfers.pause(t.id, false)} />}
          {["active", "paused", "queued"].includes(t.state) && <IconButton icon={X} label={`Cancel ${t.name}`} className="!size-7 bg-field/60" onClick={() => transfers.cancel(t.id)} />}
        </li>
      ))}
    </ul>
  );
}
