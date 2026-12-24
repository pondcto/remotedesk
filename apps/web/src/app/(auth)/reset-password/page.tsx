"use client";
import Link from "next/link";
import { useState } from "react";
import { PasswordField } from "@/components/sign-in";
import { Alert, Button, useSubmit } from "@/components/ui";
import { api } from "@/lib/api";

export default function Page() {
  const [done, setDone] = useState(false);
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api("POST", "/auth/reset-password", { token: location.hash.slice(1), password: d.get("password") });
    setDone(true);
  });
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <title>Choose a new password - RemoteMorrow</title>
      <h1 className="text-lg font-semibold">Choose a new password</h1>
      {done ? <><Alert tone="ok">Password changed. Every other sign-in was ended.</Alert><Link href="/login" className="block text-center text-blue-300 hover:underline">Sign in</Link></> : (
        <><PasswordField label="New password" autoComplete="new-password" hint="At least 10 characters." />{error && <Alert>{error}</Alert>}<Button type="submit" variant="blue" className="w-full" busy={busy}>Save password</Button></>
      )}
    </form>
  );
}
