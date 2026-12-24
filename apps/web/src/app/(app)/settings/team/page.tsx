"use client";
import { useState } from "react";
import { Share2 } from "lucide-react";
import { ShareDevice, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { ShareTable } from "@/components/shares";
import { Button, Card } from "@/components/ui";

export default function Page() {
  const { devices } = useDevices();
  const [open, setOpen] = useState(false);
  const own = devices.filter((d) => d.relation === "owner");
  return (
    <><PageTitle actions={own.length > 0 && <Button variant="primary" icon={Share2} onClick={() => setOpen(true)}>Give access</Button>}>Team & Permissions</PageTitle>
      <Card title="People with access to your computers"><div className="p-4"><ShareTable /></div></Card>{open && <ShareDevice devices={own} onClose={() => setOpen(false)} />}</>
  );
}
