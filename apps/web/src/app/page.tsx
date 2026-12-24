import { Suspense } from "react";
import { ClipboardCheck, FolderSync, Lock, Monitor, MonitorSmartphone, ScrollText, ShieldCheck, SquareTerminal, Timer, UserCheck, UsersRound, type LucideIcon } from "lucide-react";
import { HeroArt } from "@/components/hero-art";
import { SignInCard } from "@/components/sign-in";
import { SiteShell } from "@/components/site";

const STRIP: [LucideIcon, string][] = [[Lock, "End-to-End Encrypted"], [Monitor, "Multi-Monitor Support"], [Timer, "Low Latency"], [MonitorSmartphone, "Windows, macOS, Linux"]];
const FEATURES: [LucideIcon, string, string][] = [
  [Monitor, "The whole desktop", "Mouse, keyboard, every monitor and, from Windows computers, sound. Shortcuts go to the remote computer, not your own."],
  [FolderSync, "Files both ways", "Browse both computers side by side and copy files or folders. Pause and resume while you work."],
  [SquareTerminal, "Terminal and diagnostics", "A real shell, live processor, memory, disk and network readings, running processes, event logs and hardware details."],
  [UsersRound, "Share one computer, not your account", "Give someone access by username and choose what they may do. Take it back and their session ends at once."],
  [ClipboardCheck, "Quick connect", "Someone without an account can help you using a one-time code. You approve them on your own screen."],
  [ScrollText, "A record of everything", "Every connection, file copy and terminal session is logged. Export to CSV or PDF, or send events to your own systems."],
];
const SECURITY: [LucideIcon, string, string][] = [
  [Lock, "We can't watch", "Screen, keystrokes, files and terminal travel between the two computers over an encrypted WebRTC connection. When a relay is needed, it only passes on data it can't read."],
  [ShieldCheck, "A code you can check", "Both screens show the same six digits, worked out from both computers' encryption keys. If someone were in between, the codes wouldn't match."],
  [UserCheck, "The computer decides", "Access takes a person pressing Allow, or a PIN that only that computer knows and checks. Our servers can't approve a connection on your behalf."],
];

export default function Page() {
  return (
    <SiteShell>
      <section className="mx-auto grid max-w-6xl items-center gap-x-12 gap-y-10 px-4 py-12 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div>
          <h1 className="text-3xl leading-tight font-bold text-balance sm:text-[2rem]">Access and Control Your Computers Remotely from Anywhere</h1>
          <p className="mt-4 mb-7 max-w-md text-base text-dim">Install a small app once on the computers you want to reach. Then open them from any browser, with end-to-end encryption and two-factor sign-in.</p>
          <Suspense><SignInCard /></Suspense>
        </div>
        <div className="max-lg:hidden"><HeroArt /></div>
      </section>
      <section aria-label="Highlights" className="border-y border-line bg-panel">
        <ul className="mx-auto grid max-w-6xl grid-cols-2 gap-4 px-4 py-6 sm:px-6 md:grid-cols-4">{STRIP.map(([Icon, label]) => <li key={label} className="flex items-center gap-2.5 md:justify-center"><Icon size={18} className="shrink-0 text-indigo-400" />{label}</li>)}</ul>
      </section>
      <section id="features" className="mx-auto max-w-6xl scroll-mt-8 px-4 py-16 sm:px-6">
        <h2 className="text-2xl font-bold">What you can do</h2>
        <div className="mt-8 grid gap-x-10 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">{FEATURES.map(([Icon, title, text]) => <div key={title}><Icon size={22} className="text-indigo-400" /><h3 className="mt-3 text-base font-semibold">{title}</h3><p className="mt-1.5 leading-relaxed text-dim">{text}</p></div>)}</div>
      </section>
      <section id="security" className="scroll-mt-8 border-t border-line bg-panel/50">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="text-2xl font-bold">Who can get in</h2>
          <div className="mt-8 grid gap-10 md:grid-cols-3">{SECURITY.map(([Icon, title, text]) => <div key={title}><Icon size={22} className="text-ok" /><h3 className="mt-3 text-base font-semibold">{title}</h3><p className="mt-1.5 leading-relaxed text-dim">{text}</p></div>)}</div>
        </div>
      </section>
    </SiteShell>
  );
}
