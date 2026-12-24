"use client";
import { Folder } from "lucide-react";
import { DeviceTable } from "@/components/device-table";
import { NoDevices, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, Card, Empty, Spinner } from "@/components/ui";

export default function Page() {
  const { devices, loading, error } = useDevices();
  const usable = devices.filter((d) => d.permissions.files);
  return (
    <><title>File Transfer - RemoteMorrow</title><PageTitle>File Transfer</PageTitle><p className="-mt-3 mb-5 text-dim">Choose a computer to copy files to or from. Files go straight between the two computers.</p>
      {loading ? <Spinner /> : error ? <Alert>{error}</Alert> : !devices.length ? <NoDevices /> : usable.length ? <Card className="p-4"><DeviceTable devices={usable} view="files" manage={false} /></Card> : <Empty icon={Folder} title="You don't have file access to any computer" />}</>
  );
}
