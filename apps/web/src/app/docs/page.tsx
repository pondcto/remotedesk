import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { SiteShell } from "@/components/site";

export const metadata: Metadata = { title: "Docs" };
const SECTIONS: [id: string, title: string, body: ReactNode][] = [
  ["setup", "Set up a computer", <ol key="1">
    <li>On the computer you want to control, <Link href="/download">download</Link> and install RemoteMorrow Host.</li>
    <li>In your browser, open <Link href="/add-device">Add Device</Link> and enter the 9-digit code in the app. Codes last 15 minutes and work once.</li>
    <li>To connect when nobody is there, turn on Unattended access in the app and choose a PIN.</li>
    <li>On a Mac, allow Screen Recording and Accessibility when asked. Without them you can connect but not see or control anything.</li>
  </ol>],
  ["connect", "Connect", <ol key="2">
    <li>Sign in and press Connect on the computer.</li>
    <li>If someone is at the computer, compare the security code on both screens.</li>
    <li>Enter the PIN, or leave it empty to ask the person there. They have 30 seconds to answer.</li>
    <li>If the computer restarts, leave the page open. It reconnects by itself, at the Windows sign-in screen.</li>
    <li>In full screen, Keyboard/Mouse Locked also sends keys like Alt+Tab and the Windows key to the remote computer (Chrome and Edge).</li>
  </ol>],
  ["limits", "What it can't do", <ul key="3">
    <li><b>Get in after a restart without a PIN.</b> A Windows computer comes back by itself, but nobody is there to press Allow. Turn on Unattended access first.</li>
    <li><b>Open files or a terminal before anyone is signed in.</b> Sign in to Windows on the remote screen first. These always have that person&apos;s rights.</li>
    <li><b>Unlock BitLocker at startup.</b> If the computer asks for a password before Windows loads, someone has to be there.</li>
    <li><b>Macs and Linux computers with nobody signed in</b> aren&apos;t reachable. Linux also needs an X11 session, not Wayland.</li>
    <li><b>Sound</b> comes from Windows computers only.</li>
    <li><b>Two-pane file transfer</b> needs Chrome or Edge. Other browsers use the normal file picker and Downloads folder.</li>
  </ul>],
  ["trouble", "It won't connect", <ul key="4">
    <li><b>Shown as offline:</b> check that the computer is awake and connected to the internet. On a Mac or Linux, someone also has to be signed in with RemoteMorrow Host running.</li>
    <li><b>Stops at &quot;Establishing secure connection&quot;:</b> a firewall is blocking both the direct route and the relay. Allow outgoing UDP, or TCP port 3478.</li>
    <li><b>Too many wrong PINs:</b> the computer pauses PIN entry, starting at 15 minutes. Someone there can still press Allow.</li>
  </ul>],
  ["webhooks", "Webhooks", <div key="5">
    <p>Add an https address under Settings, Integrations. Each event is a POST with a JSON body holding <code>event</code>, <code>createdAt</code> and <code>data</code>. Events: <code>session.started</code>, <code>session.ended</code>, <code>session.denied</code>, <code>device.paired</code>, <code>device.removed</code>.</p>
    <p>To check that it came from us, compute HMAC-SHA256 of <code>{"<X-RemoteMorrow-Timestamp>.<raw body>"}</code> with your signing secret and compare the hex result with <code>X-RemoteMorrow-Signature</code> after its <code>sha256=</code> prefix. Refuse timestamps more than five minutes old.</p>
  </div>],
];

export default function Page() {
  return (
    <SiteShell>
      <div className="mx-auto grid max-w-5xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[11rem_1fr]">
        <nav aria-label="On this page" className="self-start md:sticky md:top-8"><ul className="space-y-2 text-dim">{SECTIONS.map(([id, title]) => <li key={id}><a href={`#${id}`} className="hover:text-ink">{title}</a></li>)}</ul></nav>
        <div className="space-y-12">
          {SECTIONS.map(([id, title, body]) => (
            <section key={id} id={id} className="scroll-mt-8 text-[15px] leading-relaxed text-slate-300 [&_a]:text-blue-300 [&_a]:underline [&_b]:text-ink [&_code]:rounded [&_code]:bg-panel-2 [&_code]:px-1 [&_code]:font-mono [&_code]:text-[13px] [&_li]:mt-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
              <h2 className="text-xl font-bold text-ink">{title}</h2>{body}
            </section>
          ))}
        </div>
      </div>
    </SiteShell>
  );
}
