"use client";
import Link from "next/link";
import { Plus } from "lucide-react";
import { DeviceTable } from "@/components/device-table";
import { NoDevices, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, buttonClass, Card, Spinner } from "@/components/ui";

export default function Page() {
  const { devices, loading, error } = useDevices();
  const own = devices.filter((d) => d.relation === "owner");
  return (
    <><title>My Computers - RemoteMorrow</title><PageTitle actions={<Link href="/add-device" className={buttonClass("primary")}><Plus size={16} />Add Device</Link>}>My Computers</PageTitle>
      {loading ? <Spinner /> : error ? <Alert>{error}</Alert> : own.length ? <Card className="p-4"><DeviceTable devices={own} /></Card> : <NoDevices />}</>
  );
}
