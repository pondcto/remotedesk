"use client";
import { KeyRound } from "lucide-react";
import { useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Badge, Button, Card, Empty, OsIcon, Table, useFeedback } from "@/components/ui";
import { api, message } from "@/lib/api";

export default function Page() {
  const { devices } = useDevices();
  const { toast, confirm } = useFeedback();
  const own = devices.filter((d) => d.relation === "owner");
  async function off(id: string, name: string) {
    if (!(await confirm({ title: `Turn off unattended access on ${name}?`, body: "Its PIN is erased. From then on someone there has to approve every connection, and only someone there can set a new PIN.", confirm: "Turn off", danger: true }))) return;
    await api("POST", `/devices/${id}/disable-unattended`).then(() => toast(`Unattended access is off on ${name}.`), (e) => toast(message(e), "bad"));
  }
  return (
    <><PageTitle>Unattended Access</PageTitle>
      <Card className="p-5">
        <p className="mb-5 max-w-2xl text-dim">With a PIN you can connect when nobody is at the computer. PINs are set in RemoteMorrow Host on each computer, stay there, and are never sent to us. That way, someone who gets into your account still can&apos;t open your computers. You can turn a PIN off from here, but not on.</p>
        {!own.length ? <Empty icon={KeyRound} title="No computers yet" /> : <Table head={["Computer", "Unattended access", ""]}>{own.map((d) => <tr key={d.id}><td><span className="flex items-center gap-2.5 font-medium"><OsIcon os={d.os} className="size-4" />{d.name}</span></td><td><Badge tone={d.unattended ? "ok" : "dim"}>{d.unattended ? "Enabled (PIN required)" : "Off"}</Badge></td><td className="text-right">{d.unattended && <Button size="sm" disabled={!d.online} title={d.online ? undefined : "The computer has to be online"} onClick={() => off(d.id, d.name)}>Turn off</Button>}</td></tr>)}</Table>}
      </Card></>
  );
}
