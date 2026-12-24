import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Forgot your password?" };
export default function Page() {
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">Forgot your password?</h1>
      <p className="leading-relaxed text-slate-300">Ask the administrator of this site for a reset link. It works once, for one hour, and lets you choose a new password. Your computers stay paired.</p>
      <Link href="/login" className="block text-center text-xs text-blue-300 hover:underline">Back to sign in</Link>
    </div>
  );
}
