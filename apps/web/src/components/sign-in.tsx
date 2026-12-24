"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { api } from "@/lib/api";
import { Alert, Button, Checkbox, cx, Field, useSubmit } from "./ui";

export function PasswordField({ label = "Password", autoComplete, name = "password", hint }: { label?: string; autoComplete: "current-password" | "new-password"; name?: string; hint?: string }) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div className="relative">
      <Field label={label} name={name} type={shown ? "text" : "password"} autoComplete={autoComplete} hint={hint} required minLength={autoComplete === "new-password" ? 10 : undefined} />
      <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? "Hide password" : "Show password"} className="absolute top-8.5 right-3 text-dim hover:text-ink"><Icon size={16} /></button>
    </div>
  );
}

/** Only paths on this site, so a crafted link can't bounce someone elsewhere after signing in. */
const safeNext = (next: string | null) => (next && /^\/(?![/\\])/.test(next) ? next : "/dashboard");

export function SignInForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [ticket, setTicket] = useState<string | null>(null);
  const password = useSubmit(async (d) => {
    const res = await api<{ mfa?: true; ticket?: string }>("POST", "/auth/login", { username: d.get("username"), password: d.get("password"), remember: d.get("remember") === "on" });
    if (res.mfa) setTicket(res.ticket!);
    else router.push(next);
  });
  const second = useSubmit(async (d) => {
    await api("POST", "/auth/mfa", { ticket, code: d.get("code") });
    router.push(next);
  });
  if (ticket) {
    return (
      <form onSubmit={second.onSubmit} className="space-y-4">
        <Field label="Two-factor code" name="code" autoComplete="one-time-code" autoFocus required minLength={6} maxLength={40} hint="From your authenticator app, or one of your recovery codes." />
        {second.error && <Alert>{second.error}</Alert>}
        <Button type="submit" variant="blue" className="w-full" busy={second.busy}>Verify</Button>
        <button type="button" className="text-dim hover:text-ink" onClick={() => setTicket(null)}>Back</button>
      </form>
    );
  }
  return (
    <form onSubmit={password.onSubmit} className="space-y-4">
      <Field label="Username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={64} />
      <PasswordField autoComplete="current-password" />
      <div className="flex items-center justify-between gap-2 text-xs"><Checkbox name="remember" defaultChecked label="Remember this device" /><Link href="/forgot-password" className="text-blue-300 hover:underline">Forgot password?</Link></div>
      {password.error && <Alert>{password.error}</Alert>}
      <Button type="submit" variant="blue" className="w-full" busy={password.busy}>Sign In to Dashboard</Button>
      <p className="text-center text-xs text-dim">New here? <Link href="/signup" className="text-blue-300 hover:underline">Create an account</Link></p>
    </form>
  );
}

export function QuickConnect({ compact }: { compact?: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [named, setNamed] = useState(!compact);
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    if (!named) return setNamed(true);
    const { deviceId, deviceName } = await api<{ deviceId: string; deviceName: string }>("POST", "/quick-connect", { code, name: d.get("name") });
    router.push(`/connect/${deviceId}?guest=1&name=${encodeURIComponent(deviceName)}`);
  });
  return (
    <form onSubmit={onSubmit} className="space-y-2.5">
      <div className={cx("flex items-end gap-2", !compact && "flex-col *:w-full")}>
        <Field className="min-w-0 flex-1" label={compact ? "Join Session via Access Code" : "Access code"} placeholder="6-digit code" inputMode="numeric" autoComplete="off" required pattern="\d{3}\s?\d{3}" title="6 digits" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} />
        {compact && <Button type="submit" variant="blue" busy={busy}>Connect</Button>}
      </div>
      {named && <Field label="Your name" name="name" autoComplete="name" required maxLength={80} autoFocus={compact} hint="Shown to the person who has to approve you." />}
      {error && <Alert>{error}</Alert>}
      {!compact && <Button type="submit" variant="blue" className="w-full" busy={busy}>Connect</Button>}
    </form>
  );
}

export function SignInCard() {
  const [tab, setTab] = useState<"signin" | "code">("signin");
  return (
    <div className="w-full max-w-sm rounded-xl border border-line bg-panel p-5">
      <div role="tablist" aria-label="Ways to connect" className="mb-5 grid grid-cols-2 border-b border-line text-xs">
        {([["signin", "Sign In"], ["code", "Quick Connect with Code"]] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cx("-mb-px border-b-2 pb-2.5", tab === id ? "border-blue-hi font-semibold" : "border-transparent text-dim hover:text-ink")}>{label}</button>
        ))}
      </div>
      {tab === "signin" ? <><SignInForm /><hr className="my-4 border-line" /><QuickConnect compact /></> : <><p className="mb-4 text-dim">Someone gave you a code from their RemoteMorrow Host app? Enter it to ask for access. No account needed.</p><QuickConnect /></>}
    </div>
  );
}
