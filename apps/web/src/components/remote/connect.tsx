"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Eye, EyeOff, Info, LoaderCircle, LogOut, Monitor, ShieldCheck, WifiOff } from "lucide-react";
import { formatDeviceId, formatDuration, intersectPermissions, type Permissions } from "@remotemorrow/protocol";
import { RemoteSession, type Credentials } from "@/lib/remote/session";
import { Socket } from "@/lib/socket";
import { AccountProvider, useAccount } from "../account";
import { PermissionBoxes } from "../devices";
import { Alert, Button, buttonClass, cx, Logo, Spinner } from "../ui";
import { useSession } from "./hooks";
import { Screen, type View } from "./screen";

interface Props { deviceId: string; guest: boolean; guestDeviceName?: string; view?: string }

export function Connect(props: Props) {
  return props.guest ? <GuestConnect {...props} /> : <AccountProvider><MemberConnect {...props} /></AccountProvider>;
}
function MemberConnect(props: Props) {
  const { socket, presence } = useAccount();
  return <Connection {...props} socket={socket} online={presence.get(props.deviceId)?.online ?? false} />;
}
function GuestConnect(props: Props) {
  const [socket, setSocket] = useState<Socket | null>(null);
  useEffect(() => {
    const s = new Socket("/ws?guest=1", () => location.assign("/"));
    setSocket(s);
    return () => s.close();
  }, []);
  return socket ? <Connection {...props} socket={socket} online={false} /> : <Spinner />;
}

/** How long to wait for a computer that is restarting. Installing updates can take a while. */
const WAIT_FOR_RETURN = 30 * 60_000;

function Connection({ deviceId, guest, view, socket, online }: Props & { socket: Socket; online: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<RemoteSession | null>(null);
  const resume = useRef<{ with: Credentials; since: number } | null>(null);
  useEffect(() => {
    const s = new RemoteSession(socket, deviceId, resume.current?.with);
    setSession(s);
    const off = s.subscribe(() => {
      if (s.state.phase === "active") resume.current = null;
      else if (s.state.phase === "ended" && s.state.comingBack) {
        // From a session that got in by PIN, or from an earlier try at getting back to it.
        const credentials = s.credentials ?? resume.current?.with;
        if (credentials) resume.current = { with: credentials, since: resume.current?.since ?? Date.now() };
      } else if (s.state.phase === "ended" || s.state.denied) resume.current = null;
    });
    const leave = () => s.end("The viewer closed the page");
    addEventListener("pagehide", leave);
    return () => {
      off();
      removeEventListener("pagehide", leave);
      s.end();
    };
  }, [socket, deviceId, attempt]);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const restart = () => {
    resume.current = null;
    retry();
  };
  if (!session) return <Spinner />;
  return <Stage key={attempt} session={session} guest={guest} view={view} online={online} waitingSince={() => resume.current?.since ?? null} onReturn={retry} onRetry={restart} />;
}

interface StageProps { session: RemoteSession; guest: boolean; view?: string; online: boolean; waitingSince: () => number | null; onReturn: () => void; onRetry: () => void }

function Stage({ session, guest, view, online, waitingSince, onReturn, onRetry }: StageProps) {
  const state = useSession(session);
  const home = guest ? "/" : "/dashboard";
  const [gaveUp, setGaveUp] = useState(false);
  const since = state.phase === "ended" && !gaveUp ? waitingSince() : null;
  if (state.phase === "active") return <Screen session={session} initialView={(["files", "terminal", "processes", "specs", "events"].includes(view ?? "") ? view : "desktop") as View} />;
  if (since !== null) return <Returning name={state.device?.name} reason={state.endReason} since={since} online={online} home={home} onReturn={onReturn} onGiveUp={() => setGaveUp(true)} />;
  if (session.automatic && !state.denied && state.phase !== "ended") return <Notice busy title={`Reconnecting to ${state.device?.name ?? "the computer"}...`} text="It's back online." home={home} />;
  if (state.phase === "ended") return <Notice title={state.granted ? "Session ended" : "Not connected"} text={state.endReason ?? ""} home={home} homeLabel={guest ? "Back to start" : "Dashboard"} action={<Button variant="primary" onClick={onRetry}>Connect again</Button>} />;
  return <Setup session={session} guest={guest} home={home} />;
}

function Notice({ title, text, busy, home, homeLabel = "Dashboard", action }: { title: string; text: string; busy?: boolean; home: string; homeLabel?: string; action?: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-md rounded-xl border border-line bg-panel p-7 text-center">
        {busy ? <LoaderCircle size={32} className="mx-auto animate-spin text-blue-400" /> : <WifiOff size={32} className="mx-auto text-dim" />}<h1 className="mt-4 text-lg font-semibold">{title}</h1><p role="status" className="mt-1.5 text-dim">{text}</p>
        <div className="mt-6 flex justify-center gap-2.5"><Link href={home} className={buttonClass("outline")}>{homeLabel}</Link>{action}</div>
      </div>
    </main>
  );
}

/** Waits for the computer to come back, then connects again without asking for anything. */
function Returning({ name, reason, since, online, home, onReturn, onGiveUp }: { name?: string; reason: string | null; since: number; online: boolean; home: string; onReturn: () => void; onGiveUp: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    // It may still look online for a moment while it shuts down.
    if (!online) return;
    const t = setTimeout(onReturn, 3000);
    return () => clearTimeout(t);
  }, [online, onReturn]);
  const waited = Math.max(0, now - since);
  useEffect(() => { if (waited > WAIT_FOR_RETURN) onGiveUp(); }, [waited, onGiveUp]);
  return <Notice busy title={`Waiting for ${name ?? "the computer"} to come back`} text={`${reason ?? ""} This page reconnects by itself, so you can leave it open (${formatDuration(waited)}).`} home={home} action={<Button onClick={onGiveUp}>Stop waiting</Button>} />;
}

function Setup({ session, guest, home }: { session: RemoteSession; guest: boolean; home: string }) {
  const { phase, code, device, allowed, denied, waitUntil, stats } = useSession(session);
  const [wanted, setWanted] = useState<Permissions | null>(null);
  const [shown, setShown] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const name = device?.name ?? "the computer";
  const permissions = wanted ?? (allowed && { ...allowed, blockInput: false });
  const ready = phase === "ready", waiting = phase === "waiting";
  const status = waiting ? (waitUntil ? `Waiting for someone at ${name} to answer (${Math.max(0, Math.ceil((waitUntil - now) / 1000))}s)` : "Checking access...") : ready ? "Connected securely. Enter the PIN, or ask the person there." : phase === "requesting" ? "Finding the computer..." : "Establishing a secure peer-to-peer connection via WebRTC...";
  const details: [string, string][] = device ? [
    ["OS", device.osVersion], ["IP Address", device.localIp || "Unknown"], ["Latency", stats.rttMs !== null ? `${stats.rttMs}ms` : device.latencyMs !== null ? `${device.latencyMs}ms to server` : "Measuring"],
    ["Connection Type", stats.route ? `${stats.route}${stats.tls ? ` (${stats.tls})` : ""}` : "Connecting"], ["Client Version", `v${device.clientVersion}`],
  ] : [];
  return (
    <div className="min-h-dvh">
      <header className="flex h-14 items-center gap-3 border-b border-line bg-panel px-4 sm:px-5">
        <Link href={home} className="flex items-center gap-2.5 text-lg font-semibold"><Logo size={26} /><span className="max-sm:hidden">RemoteMorrow</span></Link><span className="mx-1 h-6 w-px bg-line max-sm:hidden" />
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2 text-dim">{!guest && <><Link href="/dashboard" className="hover:text-ink">Dashboard</Link><ChevronRight size={15} /></>}<span className="truncate text-ink">Connect to {name}</span></nav>
        <Link href={home} aria-label="Leave" title="Leave" className="text-dim hover:text-ink"><LogOut size={18} /></Link>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-9">
        <h1 className="mb-7 text-center text-xl font-bold">Secure Connection Setup & Device Authorization</h1>
        <div className="grid items-start gap-6 md:grid-cols-[1fr_13rem]">
          <form className="rounded-xl border border-line bg-panel p-5" onSubmit={(e) => { e.preventDefault(); if (permissions && allowed) session.authorize(intersectPermissions(permissions, allowed), String(new FormData(e.currentTarget).get("pin") ?? "") || undefined); }}>
            <h2 className="text-base font-semibold">Connecting to {name}{device && ` (ID: ${formatDeviceId(device.publicId)})`}</h2>
            <div className="mt-4 flex items-center gap-4 rounded-md border border-teal-700/70 bg-teal-950/60 px-4 py-3">
              <span className={cx("grid size-10 shrink-0 place-items-center rounded-full bg-teal-600/30 text-teal-200", !ready && "animate-pulse")}><ShieldCheck size={21} /></span>
              <div><p className="font-semibold">{waiting ? "Awaiting Authorization" : ready ? "Ready to Authorize" : "Connecting"}</p><p role="status" className="text-xs text-teal-100/80">{status}</p></div>
            </div>
            <h3 className="mt-5 mb-2 font-semibold">Security Code Verification</h3>
            <output data-testid="security-code" className="inline-block rounded-md border border-line bg-field/70 px-3 py-1.5 font-mono text-xl font-bold tracking-[.18em]">{code ? `${code.slice(0, 3)} ${code.slice(3)}` : "--- ---"}</output>
            <p className="mt-3 flex gap-2.5 rounded-md bg-blue-950/60 px-3 py-2.5 text-blue-100"><Info size={16} className="mt-0.5 shrink-0 text-blue-400" />If someone is at {name}, check that they see this same code. If it differs, stop: the connection isn&apos;t private.</p>
            {device?.unattended && (
              <div className="mt-5">
                <label htmlFor="pin" className="mb-2 block font-semibold">Enter Session Passcode</label>
                <div className="relative"><input id="pin" name="pin" type={shown ? "text" : "password"} inputMode="numeric" autoComplete="off" pattern="\d{6,12}" title="6 to 12 digits" placeholder="PIN for this computer" autoFocus className="w-full rounded-md border border-line bg-field/70 px-3 py-2 pr-10 placeholder:text-slate-500" /><button type="button" aria-label={shown ? "Hide PIN" : "Show PIN"} onClick={() => setShown(!shown)} className="absolute top-2.5 right-3 text-dim hover:text-ink">{shown ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
                <p className="mt-1.5 text-xs text-dim">Leave it empty to ask the person at the computer instead.</p>
              </div>
            )}
            {permissions && <fieldset className="mt-5" disabled={waiting}><legend className="mb-2.5 font-semibold">Access Permissions</legend><PermissionBoxes value={permissions} onChange={setWanted} allowed={allowed!} /></fieldset>}
            {denied && <div className="mt-4"><Alert>{denied.message}</Alert></div>}
            <div className="mt-5 flex justify-between gap-3 border-t border-line pt-4"><Link href={home} className={buttonClass("outline")}>Cancel Connection</Link><Button type="submit" variant="primary" className="min-w-44" disabled={!ready} busy={waiting}>{device?.unattended ? "Authorize & Connect" : "Ask to Connect"}</Button></div>
          </form>
          <aside className="rounded-xl border border-line bg-panel max-md:order-first"><div className="grid place-items-center border-b border-line py-4 max-md:hidden"><Monitor size={38} className="text-blue-400" strokeWidth={1.6} /></div><div className="p-4"><h2 className="mb-3 font-semibold">Device Details</h2><dl className="grid gap-3 text-[13px] max-md:grid-cols-2">{details.map(([k, v]) => <div key={k}><dt className="text-dim">{k}</dt><dd>{v}</dd></div>)}</dl></div></aside>
        </div>
      </main>
    </div>
  );
}
