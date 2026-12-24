import type { Metadata } from "next";
import { Connect } from "@/components/remote/connect";

export const metadata: Metadata = { title: "Remote session", robots: { index: false } };
export default async function Page({ params, searchParams }: { params: Promise<{ deviceId: string }>; searchParams: Promise<{ guest?: string; name?: string; view?: string }> }) {
  const { deviceId } = await params;
  const { guest, name, view } = await searchParams;
  return <Connect deviceId={deviceId} guest={guest === "1"} guestDeviceName={name} view={view} />;
}
