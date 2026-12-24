import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Logo } from "@/components/ui";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2.5 text-xl font-semibold"><Logo size={32} />RemoteMorrow</Link>
        <div className="rounded-xl border border-line bg-panel p-6"><Suspense>{children}</Suspense></div>
      </div>
    </main>
  );
}
