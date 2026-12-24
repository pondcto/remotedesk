"use client";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { DeviceTable } from "@/components/device-table";
import { NoDevices, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, Button, buttonClass, Card, IconButton, Input, Spinner, useFeedback, useSubmit } from "@/components/ui";
import { api, message, refresh, useQuery, type Group } from "@/lib/api";

function Groups() {
  const { data } = useQuery<{ groups: Group[] }>("/groups");
  const { toast } = useFeedback();
  const { busy, error, onSubmit } = useSubmit(async (d, form) => {
    await api("POST", "/groups", { name: d.get("name") });
    form.reset();
    refresh("/groups");
  });
  return (
    <Card title="Groups"><div className="space-y-4 p-5">
      <form onSubmit={onSubmit} className="flex max-w-sm gap-2"><Input name="name" aria-label="Group name" placeholder="New group, such as Office" required maxLength={40} /><Button type="submit" busy={busy}>Add</Button></form>{error && <Alert>{error}</Alert>}
      <ul className="flex flex-wrap gap-2">{data?.groups.map((g) => <li key={g.id} className="flex items-center gap-1.5 rounded-md border border-line py-0.5 pr-1 pl-3">{g.name}<span className="text-dim">{g.devices}</span><IconButton icon={Trash2} label={`Delete group ${g.name}`} className="!size-7" onClick={() => api("DELETE", `/groups/${g.id}`).then(() => refresh("/groups", "/devices"), (e) => toast(message(e), "bad"))} /></li>)}</ul>
    </div></Card>
  );
}
export default function Page() {
  const { devices, loading } = useDevices();
  const own = devices.filter((d) => d.relation === "owner");
  return (
    <><PageTitle actions={<Link href="/add-device" className={buttonClass("primary")}><Plus size={16} />Add Device</Link>}>Device Management</PageTitle>
      <div className="space-y-5">{loading ? <Spinner /> : own.length ? <Card className="p-4"><DeviceTable devices={own} /></Card> : <NoDevices />}<Groups /></div></>
  );
}
