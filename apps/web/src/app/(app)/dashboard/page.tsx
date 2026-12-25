"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowLeftRight, ArrowUpDown, Circle, CircleDot, Funnel, Gauge, Monitor, Plus, Search, Users, type LucideIcon } from "lucide-react";
import { digitsOnly, formatBytes } from "@remotemorrow/protocol";
import { useAccount } from "@/components/account";
import { DeviceCard, ManageDevice, NoDevices, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, buttonClass, cx, Empty, Spinner } from "@/components/ui";
import { useQuery, type Device } from "@/lib/api";

function Stat({ icon: Icon, tint, label, value }: { icon: LucideIcon; tint: string; label: string; value: string }) {
  return <div className="flex items-center gap-3.5 rounded-xl border border-line bg-panel p-4"><span className={cx("grid size-10 shrink-0 place-items-center rounded-lg", tint)}><Icon size={20} /></span><div className="min-w-0"><p className="truncate text-dim">{label}</p><p className="text-lg leading-tight font-semibold">{value}</p></div></div>;
}

export default function Page() {
  const { user, onlineClients } = useAccount();
  const isAdmin = user.role === "admin";
  const { devices, loading, error } = useDevices();
  const { data: overview } = useQuery<{ avgLatencyMs: number | null; bytes: number }>("/overview");
  const [filter, setFilter] = useState<"all" | "online" | "offline">("all");
  const [q, setQ] = useState("");
  const [managed, setManaged] = useState<Device | null>(null);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return devices.filter((d) => (filter === "all" || d.online === (filter === "online"))
      && (!needle || [d.name, d.hostname, d.localIp, d.publicIp, d.group, d.osVersion, ...d.tags].some((v) => v?.toLowerCase().includes(needle)) || (/^[\d\s-]{3,}$/.test(needle) && d.publicId.includes(digitsOnly(needle)))));
  }, [devices, filter, q]);
  const online = devices.filter((d) => d.online).length;
  return (
    <>
      <title>Dashboard - RemoteMorrow</title>
      <PageTitle actions={<Link href="/add-device" className={buttonClass("primary")}><Plus size={16} />Add Device</Link>}>{isAdmin ? "All Computers" : "My Connected Computers"}</PageTitle>
      <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat icon={Monitor} tint="bg-indigo-950 text-indigo-400" label="Active Devices" value={loading ? "-" : `${online}/${devices.length}`} />
        <Stat icon={Users} tint="bg-green-950 text-ok" label="Browsers Signed In" value={String(onlineClients)} />
        <Stat icon={Gauge} tint="bg-purple-950 text-purple-400" label="Avg. Latency" value={overview?.avgLatencyMs == null ? "-" : `${overview.avgLatencyMs}ms`} />
        <Stat icon={ArrowUpDown} tint="bg-indigo-950 text-indigo-400" label="Data Transferred" value={overview ? formatBytes(overview.bytes) : "-"} />
      </div>
      {loading ? <Spinner /> : error ? <Alert>{error}</Alert> : !devices.length ? <NoDevices /> : (
        <>
          <div className="mb-4 flex flex-wrap gap-3">
            <label className="relative min-w-56 flex-1"><span className="sr-only">Search devices</span><Search size={16} className="absolute top-1/2 left-3 -translate-y-1/2 text-dim" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search devices by name, IP, or tag..." className="w-full rounded-md border border-line bg-panel py-2 pr-3 pl-9 placeholder:text-slate-500" /></label>
            <div role="group" aria-label="Filter by status" className="flex overflow-hidden rounded-md border border-line bg-panel">
              {([["all", "All", Funnel, ""], ["online", "Online", CircleDot, "text-ok"], ["offline", "Offline", Circle, "text-dim"]] as const).map(([id, label, Icon, tint]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={cx("flex items-center gap-2 border-line px-3 not-first:border-l", filter === id ? "bg-field" : "hover:bg-panel-2")}><Icon size={14} className={tint} />{label}</button>)}
            </div>
            <Link href="/dashboard/sessions" className={buttonClass("outline")}><ArrowLeftRight size={15} />Remote Sessions</Link>
          </div>
          {shown.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{shown.map((d) => <DeviceCard key={d.id} device={d} onManage={setManaged} />)}</div> : <Empty icon={Search} title="No computers match" />}
        </>
      )}
      {managed && <ManageDevice device={managed} onClose={() => setManaged(null)} />}
    </>
  );
}
