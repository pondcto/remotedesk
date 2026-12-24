"use client";
import type { ReactNode } from "react";
import { File, History, House, Monitor, Settings, SlidersHorizontal, Users } from "lucide-react";
import { useAccount } from "@/components/account";
import { Brand, Shell, UserMenu, type NavItem } from "@/components/shell";
import { Badge } from "@/components/ui";

const NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: House }, { href: "/dashboard/computers", label: "My Computers", icon: Monitor }, { href: "/dashboard/shared", label: "Shared Access", icon: Users },
  { href: "/dashboard/files", label: "File Transfer", icon: File }, { href: "/dashboard/sessions", label: "Sessions Log", icon: History }, { href: "/settings/general", label: "Settings", icon: Settings },
];
const ADMIN: NavItem = { href: "/dashboard/admin", label: "Admin Panel", icon: SlidersHorizontal };

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const { user } = useAccount();
  return <Shell nav={user.role === "admin" ? [...NAV, ADMIN] : NAV} header={<Brand />} actions={<><Badge tone="ok" dot>Online</Badge><span className="h-7 w-px bg-line" /><UserMenu detailed /></>}>{children}</Shell>;
}
