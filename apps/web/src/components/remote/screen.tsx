"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleDot, Clipboard, FileText, Folder, Keyboard, List, Lock, LogOut, Maximize, Minimize, Monitor, MonitorCog, Mouse, PanelRight, Power, Proportions, RotateCw, Settings, SquareTerminal, TriangleAlert, Volume2, VolumeX, X, type LucideIcon } from "lucide-react";
import type { SystemAction } from "@remotemorrow/protocol";
import { usePrefs, type Prefs } from "@/lib/prefs";
import type { RemoteSession } from "@/lib/remote/session";
import { saveBlob } from "@/lib/remote/transfers";
import { Button, cx, IconButton, Logo, Modal, Select, Toggle, useFeedback } from "../ui";
import { Desktop, errorToast, type CaptureState } from "./desktop";
import { Files } from "./files";
import { useSession, useStats } from "./hooks";
import { SidePanel } from "./panel";
import { EventLogs, Processes, Specs } from "./system";
import { TerminalView } from "./terminal";

export type View = "desktop" | "files" | "terminal" | "processes" | "specs" | "events";
const TABS: [View, string, LucideIcon, "files" | "system" | null][] = [
  ["desktop", "Desktop Control", Monitor, null], ["files", "File Transfer", Folder, "files"], ["terminal", "Terminal & Diagnostics", SquareTerminal, "system"],
  ["processes", "Processes / Task Manager", List, "system"], ["specs", "System Specs", MonitorCog, "system"], ["events", "Event Logs", FileText, "system"],
];

export function useSystemAction(session: RemoteSession) {
  const { toast, confirm } = useFeedback();
  const { device, signInScreen } = useSession(session);
  const name = device?.name ?? "the computer";
  const returns = signInScreen && !!session.credentials;
  const WARN: Partial<Record<SystemAction, [title: string, body: string, confirm: string]>> = {
    restart: [`Restart ${name}?`, `Unsaved work there is lost. ${returns ? "This page reconnects by itself once it's back, at the Windows sign-in screen." : signInScreen ? "It comes back online before anyone signs in, but without a PIN someone there has to let you in." : "The computer comes back online only after someone signs in to it."}`, "Restart now"],
    safe_mode: [`Reboot ${name} to recovery options?`, "Someone has to be at the computer to choose Safe Mode, and you can't reach it remotely until it starts normally again.", "Reboot anyway"],
    sign_out: [`Sign out of ${name}?`, `Programs there close and unsaved work is lost.${signInScreen ? " You'll see the Windows sign-in screen." : " You can't reconnect until someone signs in at the computer."}`, "Sign out"],
    // Where the lock screen can be used from here, locking is harmless.
    ...(signInScreen ? {} : { lock: [`Lock ${name}?`, "The lock screen can't be shown or controlled remotely. You'll need someone there to unlock it.", "Lock"] }),
  };
  return async (action: SystemAction): Promise<void> => {
    const w = WARN[action];
    if (w && !(await confirm({ title: w[0], body: w[1], confirm: w[2], danger: true }))) return;
    if (action === "check_updates" || action === "report") toast("Working on it. This can take a minute.");
    try {
      const result = await session.call("system.action", { action });
      if (result.report) saveBlob(new Blob([result.report], { type: "text/plain" }), `${name}-diagnostics.txt`);
      toast(result.message);
      session.note(result.message.split("\n")[0]!);
    } catch (e) {
      errorToast(toast)(e);
    }
  };
}

function Tool({ icon: Icon, label, status, tone, active, disabled, onClick, testId }: { icon: LucideIcon; label: string; status?: string; tone?: "ok" | "bad"; active?: boolean; disabled?: boolean; onClick: () => void; testId?: string }) {
  return (
    <button type="button" title={status ? `${label} · ${status}` : label} data-testid={testId} onClick={onClick} disabled={disabled} aria-pressed={active} aria-label={label} className={cx("group relative grid size-8 shrink-0 place-items-center rounded-md text-slate-200 transition-colors disabled:opacity-35 disabled:pointer-events-none", active ? "bg-white/15" : "hover:bg-white/10", tone === "bad" && "text-bad")}>
      <Icon size={16} />
      {tone === "ok" && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-green-500" />}
      {tone === "bad" && status && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-red-500 animate-pulse" />}
    </button>
  );
}
function MenuTool({ icon, label, status, children, disabled }: { icon: LucideIcon; label: string; status?: string; children: (close: () => void) => ReactNode; disabled?: boolean }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setAt(null); };
    addEventListener("pointerdown", close);
    addEventListener("keydown", close);
    return () => { removeEventListener("pointerdown", close); removeEventListener("keydown", close); };
  }, [at]);
  return (
    <div ref={ref} aria-haspopup="menu" className="relative">
      <Tool icon={icon} label={label} status={status ?? "▾"} disabled={disabled} active={!!at} onClick={() => { const r = ref.current!.getBoundingClientRect(); setAt(at ? null : { left: Math.min(r.left, innerWidth - 240), top: r.bottom + 6 }); }} />
      {at && <div role="menu" style={at} className="fixed z-40 w-56 rounded-lg border border-line bg-stage-2 p-1.5 shadow-xl [&>button]:flex [&>button]:w-full [&>button]:items-center [&>button]:gap-2.5 [&>button]:rounded-md [&>button]:px-3 [&>button]:py-2 [&>button]:text-left [&>button:hover]:bg-white/10">{children(() => setAt(null))}</div>}
    </div>
  );
}
const Divider = () => <span className="mx-0.5 h-6 w-px shrink-0 bg-white/10" />;

export function Screen({ session, initialView }: { session: RemoteSession; initialView: View }) {
  const state = useSession(session);
  const { device, granted, displays, displayId, stats, clipboard, warnings } = state;
  const { toast } = useFeedback();
  const [prefs, setPrefs] = usePrefs();
  const perm = granted!;
  const allowedView = (v: View) => { const need = TABS.find((t) => t[0] === v)![3]; return !need || perm[need]; };
  const [view, setView] = useState<View>(allowedView(initialView) ? initialView : "desktop");
  const [captured, setCaptured] = useState(true);
  const [captureState, setCaptureState] = useState<CaptureState>("released");
  const [clipboardOn, setClipboardOn] = useState(true);
  const [muted, setMuted] = useState(true);
  const [full, setFull] = useState(false);
  const [panel, setPanel] = useState(true);
  const [settings, setSettings] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [notes, setNotes] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const history = useStats(session, perm.system);
  const act = useSystemAction(session);
  const fail = errorToast(toast);

  useEffect(() => { if (innerWidth < 900) setPanel(false); }, []);
  useEffect(() => setNotes(true), [warnings.length]);
  useEffect(() => { if (prefs.quality !== "auto") session.call("quality.set", { mode: prefs.quality }).catch(() => {}); }, [session, prefs.quality]);
  const block = (enabled: boolean) => session.call("input.block", { enabled }).then(() => setBlocked(enabled), fail);
  const asked = useRef(false);
  useEffect(() => {
    if (perm.blockInput && !asked.current) void block(true);
    asked.current = true;
  }, [perm.blockInput]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onChange = () => {
      const on = !!document.fullscreenElement;
      setFull(on);
      const keyboard = (navigator as { keyboard?: { lock(): Promise<void>; unlock(): void } }).keyboard;
      if (on && prefs.lockKeyboard) void keyboard?.lock().catch(() => {});
      else keyboard?.unlock();
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [prefs.lockKeyboard]);
  const toggleFull = () => void (document.fullscreenElement ? document.exitFullscreen() : root.current!.requestFullscreen()).catch(fail);

  // ---- recording ---------------------------------------------------------------------------

  useEffect(() => () => { if (recorder.current?.state === "recording") recorder.current.stop(); }, []);
  function toggleRecording() {
    if (recorder.current?.state === "recording") return recorder.current.stop();
    const parts: Blob[] = [];
    const type = ["video/webm;codecs=vp9,opus", "video/webm", "video/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    let r: MediaRecorder;
    try {
      r = new MediaRecorder(session.media, { mimeType: type, videoBitsPerSecond: 8_000_000 });
      r.start(2000);
    } catch (e) {
      return fail(e);
    }
    r.ondataavailable = ({ data }) => parts.push(data);
    r.onstop = () => {
      setRecording(false);
      session.call("recording.notify", { active: false }).catch(() => {});
      saveBlob(new Blob(parts, { type: type?.split(";")[0] }), `${device?.name ?? "session"}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${type?.includes("mp4") ? "mp4" : "webm"}`);
    };
    recorder.current = r;
    setRecording(true);
    session.call("recording.notify", { active: true }).catch(fail);
  }

  const setSound = (on: boolean) => {
    setMuted(!on);
    session.call("audio.set", { enabled: on }).catch((e) => { setMuted(true); fail(e); });
  };
  const index = displays.findIndex((d) => d.id === displayId);
  const canClipboard = clipboard !== "off";
  const tools = (
    <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
      <MenuTool icon={Monitor} label="Monitor" status={`${index + 1}/${displays.length}`} disabled={!displays.length}>{(close) => displays.map((d, i) => <button key={d.id} role="menuitemradio" aria-checked={d.id === displayId} type="button" onClick={() => { close(); session.selectDisplay(d.id).catch(fail); }}><Monitor size={16} className={d.id === displayId ? "text-blue-400" : "text-dim"} /><span>{i + 1}. {d.label}<span className="block text-xs text-dim">{d.width} x {d.height}{d.primary && ", main"}</span></span></button>)}</MenuTool>
      <Tool icon={Proportions} label="Scale" status={prefs.scale === "fit" ? "Fit" : "Actual"} active={prefs.scale === "actual"} onClick={() => setPrefs({ scale: prefs.scale === "fit" ? "actual" : "fit" })} />
      <Tool icon={full ? Minimize : Maximize} label="Full Screen" onClick={toggleFull} />
      <Divider />
      <MenuTool icon={Keyboard} label="Ctrl+Alt+Del" disabled={!perm.system}>{(close) => <>
        {state.signInScreen && <button role="menuitem" type="button" onClick={() => { close(); void act("secure_attention"); }}><Keyboard size={16} />Send Ctrl+Alt+Del</button>}
        <button role="menuitem" type="button" onClick={() => { close(); void act("task_manager"); }}><List size={16} />Task Manager</button>
        <button role="menuitem" type="button" onClick={() => { close(); void act("lock"); }}><Lock size={16} />Lock</button>
        <button role="menuitem" type="button" onClick={() => { close(); void act("sign_out"); }}><LogOut size={16} />Sign out</button>
      </>}</MenuTool>
      <Tool icon={Mouse} label="Keyboard/Mouse" status={!perm.control ? "View only" : captureState === "captured" ? "Captured" : captureState === "capturing" ? "Capturing" : captured ? "Ready" : "Free"} active={(captureState === "captured" || captureState === "capturing") && perm.control} disabled={!perm.control} onClick={() => setCaptured(!captured)} />
      <Tool icon={Clipboard} label="Clipboard Sync" status={canClipboard && clipboardOn ? "On" : "Off"} tone={canClipboard && clipboardOn ? "ok" : undefined} active={canClipboard && clipboardOn} disabled={!canClipboard} onClick={() => setClipboardOn(!clipboardOn)} />
      <Tool icon={Folder} label="File Transfer" disabled={!perm.files} onClick={() => setView("files")} testId="tool-files" />
      <Tool icon={SquareTerminal} label="Terminal" disabled={!perm.system} onClick={() => setView("terminal")} testId="tool-terminal" />
      <Tool icon={muted ? VolumeX : Volume2} label="Audio" status={muted ? "Muted" : "On"} tone={muted ? "bad" : "ok"} disabled={!perm.audio} onClick={() => setSound(muted)} />
      <Tool icon={CircleDot} label="Record Session" status={recording ? "Recording" : undefined} tone={recording ? "bad" : undefined} active={recording} onClick={toggleRecording} testId="tool-record" />
      <Tool icon={RotateCw} label="Reboot" disabled={!perm.system} onClick={() => act("restart")} />
      <Tool icon={List} label="Task Manager" disabled={!perm.system} onClick={() => setView("processes")} />
      <Divider />
      <Tool icon={Settings} label="Settings" onClick={() => setSettings(true)} />
      {!panel && <Tool icon={PanelRight} label="Side Panel" onClick={() => setPanel(true)} />}
    </div>
  );
  const disconnect = <button type="button" title="Disconnect" data-testid="disconnect" onClick={() => session.end()} aria-label="Disconnect" className="grid size-8 shrink-0 place-items-center rounded-md bg-red-600 text-white transition-colors hover:bg-red-500"><X size={16} /></button>;

  return (
    <div ref={root} className={cx("flex h-dvh flex-col", view === "desktop" ? "bg-stage" : "bg-page")}>
      <title>{`${device?.name} - RemoteMorrow`}</title>
      {view === "desktop" ? (
        <header className="flex items-center gap-2 border-b border-white/10 px-2 py-1.5">
          <Logo size={22} className="shrink-0 max-md:hidden" />
          <div className="min-w-0 max-md:hidden"><h1 data-testid="session-line" className="truncate text-sm font-medium">{device?.name}<span className="ml-2 text-[11px] font-normal text-dim">{stats.height ? `${stats.height}p ${stats.fps}fps` : ""}{stats.rttMs !== null ? ` · ${stats.rttMs}ms` : ""}{stats.route ? ` · ${stats.route}` : ""}</span></h1></div>
          <div className="min-w-0 flex-1" />{tools}{disconnect}
        </header>
      ) : (
        <header className="flex items-center gap-3 border-b border-line px-4 pt-3">
          <div role="tablist" aria-label="Session" className="flex flex-1 gap-1 overflow-x-auto">
            {TABS.filter(([v]) => allowedView(v)).map(([v, label, Icon]) => <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={cx("flex shrink-0 items-center gap-2 rounded-t-md border border-b-2 px-3 py-2", view === v ? "border-line border-b-blue-hi bg-blue-950/60 font-semibold text-blue-300" : "border-transparent text-dim hover:text-ink")}><Icon size={16} />{label}</button>)}
          </div>
          <Button variant="danger" size="sm" icon={Power} data-testid="disconnect" onClick={() => session.end()} className="mb-2">Disconnect</Button>
        </header>
      )}
      {notes && warnings.length > 0 && <div role="status" className="flex items-start gap-2.5 border-b border-amber-900/60 bg-amber-950/50 px-4 py-2 text-amber-200"><TriangleAlert size={16} className="mt-0.5 shrink-0" /><div className="flex-1">{warnings.map((w) => <p key={w}>{w}</p>)}</div><IconButton icon={X} label="Dismiss" className="!size-6" onClick={() => setNotes(false)} /></div>}
      <div className={cx("flex min-h-0 flex-1", view !== "desktop" && "hidden")}>
        <div className="relative flex min-w-0 flex-1 p-1.5">
          <Desktop session={session} scale={prefs.scale} captured={captured} clipboardOn={clipboardOn} muted={muted} hidden={view !== "desktop"} onCaptureStateChange={setCaptureState} />
          {!full && state.secure && <p data-testid="status" data-secure className="pointer-events-none absolute top-1.5 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-b-md bg-slate-800/90 px-3 py-1 text-xs whitespace-nowrap max-sm:hidden"><span className="size-2 rounded-full bg-green-500" />Windows security screen</p>}
        </div>
        {panel && !full && <SidePanel session={session} stats={history} onClose={() => setPanel(false)} />}
      </div>
      {view !== "desktop" && view !== "files" && (
        <main className="min-h-0 flex-1 overflow-y-auto p-4">
          {view === "terminal" && <TerminalView session={session} stats={history} />}
          {view === "processes" && <Processes session={session} />}
          {view === "specs" && <Specs session={session} />}
          {view === "events" && <EventLogs session={session} />}
        </main>
      )}
      {/* Stays mounted, so an open folder and its place survive a trip to another tab. */}
      {perm.files && <div className={cx("min-h-0 flex-1 overflow-y-auto", view !== "files" && "hidden")}><Files session={session} visible={view === "files"} /></div>}
      {settings && (
        <Modal title="Session settings" onClose={() => setSettings(false)}>
          <div className="space-y-4 [&>*]:flex [&>*]:items-center [&>*]:justify-between [&>*]:gap-4">
            <label>Picture quality<Select value={prefs.quality} onChange={(e) => { const mode = e.target.value as Prefs["quality"]; setPrefs({ quality: mode }); if (mode === "auto") session.call("quality.set", { mode }).catch(fail); }}><option value="auto">Automatic</option><option value="sharp">Sharp</option><option value="smooth">Smooth</option></Select></label>
            <div>Send system shortcuts in full screen<Toggle label="Send system shortcuts in full screen" on={prefs.lockKeyboard} onChange={(lockKeyboard) => setPrefs({ lockKeyboard })} /></div>
            {perm.blockInput && <div>Suppress input at the remote computer<Toggle label="Suppress input at the remote computer" on={blocked} onChange={block} /></div>}
          </div>
          <dl className="mt-5 grid grid-cols-[8rem_1fr] gap-y-1.5 border-t border-line pt-4 text-xs [&>dt]:text-dim"><dt>Route</dt><dd>{stats.route ?? "-"}</dd><dt>Key exchange</dt><dd>{stats.tls ?? "Not reported by this browser"}</dd><dt>Cipher</dt><dd>{stats.cipher ?? "Not reported by this browser"}</dd><dt>Security code</dt><dd>{state.code}</dd><dt>Traffic</dt><dd>{stats.mbps.toFixed(1)} Mbps, {stats.lossPct.toFixed(1)}% lost</dd></dl>
        </Modal>
      )}
    </div>
  );
}
