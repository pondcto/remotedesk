"use client";
import { useState } from "react";
import { Share2, Users } from "lucide-react";
import { DeviceTable } from "@/components/device-table";
import { ShareDevice, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { ShareTable } from "@/components/shares";
import { Button, Card, Empty } from "@/components/ui";

export default function Page() {
  const { devices } = useDevices();
  const [sharing, setSharing] = useState(false);
  const own = devices.filter((d) => d.relation === "owner"), shared = devices.filter((d) => d.relation === "shared");
  return (
    <><title>Shared Access - RemoteMorrow</title><PageTitle actions={own.length > 0 && <Button variant="primary" icon={Share2} onClick={() => setSharing(true)}>Share a computer</Button>}>Shared Access</PageTitle>
      <div className="space-y-5">
        <Card title="Shared with me"><div className="p-4">{shared.length ? <DeviceTable devices={shared} /> : <Empty icon={Users} title="Nothing shared with you yet" />}</div></Card>
        <Card title="Shared by me"><div className="p-4"><ShareTable /></div></Card>
      </div>
      {sharing && <ShareDevice devices={own} onClose={() => setSharing(false)} />}</>
  );
}
