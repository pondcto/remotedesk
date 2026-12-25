"use client";
import Link from "next/link";
import { useState } from "react";
import { Ellipsis } from "lucide-react";
import { formatDeviceId } from "@remotemorrow/protocol";
import { timeAgo, type Device } from "@/lib/api";
import { ManageDevice } from "./devices";
import { Badge, buttonClass, IconButton, OsIcon, Table } from "./ui";

export function DeviceTable({ devices, view, manage = true }: { devices: Device[]; view?: string; manage?: boolean }) {
  const [managed, setManaged] = useState<Device | null>(null);
  return (
    <>
      <Table head={["Computer", "ID", "Group", "Address", "Unattended", "Status", ""]}>
        {devices.map((d) => (
          <tr key={d.id}>
            <td><span className="flex items-center gap-2.5"><OsIcon os={d.os} className="size-4 shrink-0" /><span><span className="block font-medium">{d.name}</span><span className="text-xs text-dim">{d.osVersion}{d.relation !== "owner" && `, ${d.relation === "admin" ? "owned" : "shared"} by ${d.ownerName}`}</span></span></span></td>
            <td className="tabular-nums">{formatDeviceId(d.publicId)}</td><td>{d.group ?? <span className="text-dim">None</span>}</td><td>{d.localIp}</td><td>{d.unattended ? "PIN set" : <span className="text-dim">Off</span>}</td>
            <td>{d.online ? <Badge tone="ok" dot>Online</Badge> : <span className="text-dim">Seen {timeAgo(d.lastSeenAt)}</span>}</td>
            <td><span className="flex justify-end gap-1">{d.online && <Link href={`/connect/${d.id}${view ? `?view=${view}` : ""}`} className={buttonClass("primary", "sm")}>{view === "files" ? "Transfer files" : "Connect"}</Link>}{manage && <IconButton icon={Ellipsis} label={`Options for ${d.name}`} onClick={() => setManaged(d)} />}</span></td>
          </tr>
        ))}
      </Table>
      {managed && <ManageDevice device={managed} onClose={() => setManaged(null)} />}
    </>
  );
}
