"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { FileText, KeyRound, MonitorSmartphone, Plug, Settings, Shield, User, Users } from "lucide-react";
import { Shell, UserMenu, type NavItem } from "@/components/shell";
import { Logo } from "@/components/ui";

const NAV: NavItem[] = [
  { href: "/settings/general", label: "General", icon: Settings }, { href: "/settings/profile", label: "My Profile", icon: User }, { href: "/settings/devices", label: "Device Management", icon: MonitorSmartphone },
  { href: "/settings/security", label: "Security & Access", icon: Shield }, { href: "/settings/unattended", label: "Unattended Access", icon: KeyRound }, { href: "/settings/audit", label: "Session Audit Logs", icon: FileText },
  { href: "/settings/team", label: "Team & Permissions", icon: Users }, { href: "/settings/integrations", label: "Integrations", icon: Plug },
];

export default function SettingsLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const current = NAV.find((n) => n.href === path)?.label;
  const dot = <span aria-hidden className="mx-2.5 text-dim max-sm:hidden">&bull;</span>;
  return (
    <Shell nav={NAV} actions={<UserMenu />} header={<div className="flex items-center truncate text-[15px]"><Link href="/dashboard" className="flex items-center gap-2.5 font-semibold"><Logo size={24} /><span className="max-sm:hidden">RemoteMorrow</span></Link>{dot}<span className="text-dim max-sm:hidden">Settings</span>{dot}<span className="ml-2.5 truncate font-semibold sm:ml-0">{current}</span></div>}>
      <title>{`${current ?? "Settings"} - RemoteMorrow`}</title>{children}
    </Shell>
  );
}
