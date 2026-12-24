"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LogOut, Menu, Settings, X, type LucideIcon } from "lucide-react";
import { useAccount } from "./account";
import { Avatar, cx, IconButton, Logo } from "./ui";

export interface NavItem { href: string; label: string; icon: LucideIcon }

export function UserMenu({ detailed }: { detailed?: boolean }) {
  const { user, signOut } = useAccount();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.open && (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current.contains(e.target as Node))) ref.current.open = false;
    };
    addEventListener("pointerdown", close);
    addEventListener("keydown", close);
    return () => {
      removeEventListener("pointerdown", close);
      removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className="relative">
      <summary aria-label="Account menu" className="flex list-none items-center gap-2.5 rounded-md">
        <Avatar name={user.name} />
        {detailed && <span className="hidden text-left leading-tight sm:block"><span className="block font-medium">{user.name}{user.role === "admin" && " (Admin)"}</span><span className="text-xs text-dim">{user.username}</span></span>}
      </summary>
      <div className="absolute right-0 z-30 mt-2 w-52 rounded-lg border border-line bg-panel-2 p-1.5 shadow-xl">
        <Link href="/settings/profile" className="flex items-center gap-2.5 rounded-md px-3 py-2 hover:bg-field"><Settings size={16} />Settings</Link>
        <button type="button" onClick={signOut} className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 hover:bg-field"><LogOut size={16} />Sign out</button>
      </div>
    </details>
  );
}

export function Shell({ nav, header, actions, children }: { nav: NavItem[]; header: ReactNode; actions: ReactNode; children: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-panel px-4 sm:px-5">
        <IconButton icon={open ? X : Menu} label="Menu" className="-ml-1.5 md:hidden" aria-expanded={open} onClick={() => setOpen(!open)} />
        <div className="min-w-0 flex-1">{header}</div>
        <div className="flex items-center gap-3.5">{actions}</div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Main" className={cx("w-56 shrink-0 space-y-1 overflow-y-auto border-r border-line bg-panel p-3 max-md:absolute max-md:inset-x-0 max-md:top-14 max-md:bottom-0 max-md:z-20 max-md:w-auto", !open && "max-md:hidden")}>
          {nav.map(({ href, label, icon: Icon }) => {
            const active = path === href;
            return <Link key={href} href={href} aria-current={active ? "page" : undefined} className={cx("flex items-center gap-3 rounded-md px-3 py-2", active ? "bg-panel-2 font-medium text-white" : "text-slate-300 hover:bg-panel-2/60")}><Icon size={17} className={active ? "text-indigo-400" : "text-dim"} />{label}</Link>;
          })}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-6xl p-4 sm:p-6">{children}</div></main>
      </div>
    </div>
  );
}

export const Brand = () => <Link href="/dashboard" className="flex w-fit items-center gap-2.5 text-lg font-semibold"><Logo size={26} />RemoteMorrow</Link>;
export const PageTitle = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="text-xl font-bold">{children}</h1>{actions}</div>;
