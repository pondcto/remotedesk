import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass, cx } from "@/lib/style";
import { Logo } from "./ui";

const NAV = [["Features", "/#features"], ["Security", "/#security"], ["Download", "/download"], ["Docs", "/docs"]] as const;

export function SiteShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5 text-lg font-semibold"><Logo size={26} />RemoteMorrow</Link>
          <nav aria-label="Site" className="mx-auto hidden gap-7 text-slate-200 md:flex">{NAV.map(([label, href]) => <Link key={href} href={href} className="hover:text-white">{label}</Link>)}</nav>
          <div className="ml-auto flex gap-2.5 md:ml-0">
            <Link href="/login" className={buttonClass("outline")}>Sign In</Link>
            <Link href="/download" className={cx(buttonClass("primary"), "max-sm:hidden")}>Download Client</Link>
          </div>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t border-line bg-panel/60 text-dim">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-6 sm:px-6"><span>RemoteMorrow</span><nav aria-label="Footer" className="flex gap-5">{NAV.map(([label, href]) => <Link key={href} href={href} className="hover:text-ink">{label}</Link>)}</nav></div>
      </footer>
    </div>
  );
}
