"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronRight, CircleCheck, Copy, RefreshCw, Timer } from "lucide-react";
import { useAccount } from "@/components/account";
import { GroupSelect } from "@/components/devices";
import { DownloadCards } from "@/components/downloads";
import { UserMenu } from "@/components/shell";
import { Alert, Button, buttonClass, Checkbox, cx, Field, Logo, useFeedback } from "@/components/ui";
import { api, message } from "@/lib/api";

interface Pairing { id: string; code: string; expiresAt: string }
const STEPS = ["Download and run the installer.", "Enter the pairing code in the app.", "On a Mac, grant Screen Recording and Accessibility.", "The computer appears on your dashboard instantly."];

export default function Page() {
  const { socket } = useAccount();
  const { toast } = useFeedback();
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [paired, setPaired] = useState<{ deviceId: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const [options, setOptions] = useState({ name: "", groupId: "", unattended: false });
  const latest = useRef(options);
  latest.current = options;
  const id = pairing?.id;
  const body = (o: typeof options) => ({ name: o.name.trim() || null, groupId: o.groupId || null, unattended: o.unattended });

  async function create() {
    setError("");
    setPaired(null);
    try {
      setPairing(await api<Pairing>("POST", "/pairing", body(latest.current)));
    } catch (e) {
      setError(message(e));
    }
  }
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) void create();
    started.current = true;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => socket.on((m) => { if (m.type === "paired" && m.pairingId === id) setPaired(m); }), [socket, id]);
  // The code is already on screen while these are filled in, so changes are sent to it as they're made.
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => void api("PATCH", `/pairing/${id}`, body(options)).catch((e) => setError(message(e))), 400);
    return () => clearTimeout(t);
  }, [id, options]);

  // Capped, as this computer's clock may be a little behind the server's.
  const seconds = pairing ? Math.min(15 * 60, Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000))) : 0;
  const code = pairing?.code.replace(/(\d{3})(\d{3})(\d{3})/, "$1 - $2 - $3");
  return (
    <>
      <title>Add a computer - RemoteMorrow</title>
      <header className="flex h-16 items-center gap-3 border-b border-line bg-panel px-4 sm:px-5">
        <Link href="/dashboard" aria-label="Dashboard"><Logo size={34} /></Link>
        <div className="min-w-0 flex-1"><p className="truncate font-semibold">RemoteMorrow<span className="mx-2.5 text-dim">&bull;</span>Add New Computer</p><nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-dim"><Link href="/dashboard" className="hover:text-ink">Dashboard</Link><ChevronRight size={13} />Add New Device</nav></div>
        <UserMenu />
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        <h1 className="text-2xl font-bold">Add New Computer</h1><p className="mt-1.5 mb-8 text-dim">Install the app on the computer you want to control, then pair it with your account.</p>
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_15.5rem]">
          <div className="min-w-0 space-y-5">
            <section className="rounded-xl border border-line bg-panel p-5"><h2 className="mb-4 text-base font-semibold">Set Up Remote Access on This Computer or Another Machine</h2><DownloadCards /></section>
            <section className="rounded-xl border border-line bg-panel p-5">
              <h2 className="mb-4 text-base font-semibold">Pair with Access Code</h2>
              {paired ? (
                <div className="flex flex-wrap items-center gap-4 rounded-lg border border-green-800 bg-green-950/40 p-5"><CircleCheck size={34} className="text-ok" /><div className="flex-1"><p className="text-base font-semibold">{paired.name} is paired</p><p className="text-dim">{options.unattended ? "Choose a PIN in the app on that computer to finish unattended access." : "You can connect to it now."}</p></div><Link href="/dashboard" className={buttonClass("primary")}>Go to dashboard</Link><Button onClick={create}>Add another</Button></div>
              ) : (
                <div className="relative overflow-hidden rounded-lg border border-teal-700/70 bg-linear-to-r from-teal-950 via-indigo-950 to-purple-900/70 p-5">
                  <div className="flex items-center justify-between"><span className="font-medium">Device Provisioning Code</span>{pairing && <span role="timer" className={cx("flex items-center gap-1.5", seconds < 120 ? "text-red-400" : "text-rose-300")}><Timer size={16} />{seconds ? `Expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "Expired"}</span>}</div>
                  <div className="my-3 flex flex-wrap items-center gap-4">
                    <output data-testid="pairing-code" className={cx("text-3xl font-bold whitespace-nowrap tabular-nums sm:text-4xl", !seconds && "opacity-40")}>{code ?? "--- - --- - ---"}</output>
                    {seconds > 0 ? <Button icon={Copy} onClick={() => navigator.clipboard.writeText(pairing!.code).then(() => toast("Code copied."), () => toast("Couldn't copy. Select the code instead.", "bad"))}>Copy Code</Button> : <Button icon={RefreshCw} onClick={create}>New code</Button>}
                  </div>
                  <p className="text-slate-300">Install RemoteMorrow Host on the computer you want to control, then enter this code in it.</p>
                </div>
              )}
              {error && <div className="mt-3"><Alert>{error}</Alert></div>}
              {!paired && (
                <div className="mt-5 space-y-5">
                  <Checkbox checked={options.unattended} onChange={(e) => setOptions({ ...options, unattended: e.target.checked })} label="Enable Unattended Access (connect without local confirmation, using a PIN you choose on that computer)" />
                  <div className="grid gap-4 sm:grid-cols-2"><Field label="Device Nickname" value={options.name} maxLength={60} placeholder="Uses the computer's own name" onChange={(e) => setOptions({ ...options, name: e.target.value })} /><div><span className="mb-1.5 block font-medium">Assign to Group</span><GroupSelect value={options.groupId} onChange={(groupId) => setOptions({ ...options, groupId })} /></div></div>
                </div>
              )}
            </section>
          </div>
          <aside className="rounded-xl border border-line bg-panel p-5"><h2 className="mb-4 text-base font-semibold">Quick Guide</h2><ol className="list-decimal space-y-3.5 pl-4 text-slate-300 marker:text-dim">{STEPS.map((s) => <li key={s} className="pl-1.5">{s}</li>)}</ol></aside>
        </div>
      </main>
    </>
  );
}
