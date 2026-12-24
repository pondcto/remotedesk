import type { Metadata } from "next";
import Link from "next/link";
import { DownloadCards } from "@/components/downloads";
import { SiteShell } from "@/components/site";

export const metadata: Metadata = { title: "Download" };
export default function Page() {
  return (
    <SiteShell>
      <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
        <h1 className="text-2xl font-bold">Download RemoteMorrow Host</h1>
        <p className="mt-2 mb-8 max-w-xl text-dim">Install it on every computer you want to control. The computer you connect from needs nothing but a browser.</p>
        <DownloadCards />
        <p className="mt-6 text-dim">Next: <Link href="/add-device" className="text-blue-300 hover:underline">get a pairing code</Link> and enter it in the app.</p>
      </div>
    </SiteShell>
  );
}
