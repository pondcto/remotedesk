"use client";
import QRCode from "qrcode";
import { useState } from "react";
import { Laptop, LogOut } from "lucide-react";
import { useAccount } from "@/components/account";
import { PageTitle } from "@/components/shell";
import { PasswordField } from "@/components/sign-in";
import { Alert, Badge, Button, Card, Field, Modal, useFeedback, useSubmit } from "@/components/ui";
import { api, message, refresh, timeAgo, useQuery, type User } from "@/lib/api";
import { saveBlob } from "@/lib/remote/transfers";

function Codes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="space-y-4">
      <p className="text-dim">Keep these somewhere safe. Each one signs you in once if you lose your phone. They won&apos;t be shown again.</p>
      <ul className="grid grid-cols-2 gap-2 rounded-md bg-page p-4 font-mono">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="flex gap-2"><Button className="flex-1" onClick={() => saveBlob(new Blob([codes.join("\n")], { type: "text/plain" }), "remotemorrow-recovery-codes.txt")}>Download</Button><Button variant="primary" className="flex-1" onClick={onDone}>I saved them</Button></div>
    </div>
  );
}

function TwoFactor({ mode, onClose }: { mode: "on" | "off" | "codes"; onClose: () => void }) {
  const { setUser } = useAccount();
  const [setup, setSetup] = useState<{ secret: string; image: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const reload = async () => {
    setUser((await api<{ user: User }>("GET", "/auth/me")).user);
    refresh("/account/2fa", "/auth/sessions");
  };
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const password = d.get("password"), code = d.get("code");
    if (mode === "off") {
      await api("POST", "/account/2fa/disable", { password, code });
      await reload();
      onClose();
    } else if (mode === "codes") {
      setCodes((await api<{ recoveryCodes: string[] }>("POST", "/account/2fa/recovery-codes", { password })).recoveryCodes);
    } else if (!setup) {
      const s = await api<{ secret: string; url: string }>("POST", "/account/2fa/setup", { password });
      setSetup({ secret: s.secret, image: await QRCode.toDataURL(s.url, { margin: 1, width: 200 }) });
    } else setCodes((await api<{ recoveryCodes: string[] }>("POST", "/account/2fa/enable", { code: String(code).replace(/\s/g, "") })).recoveryCodes);
  });
  const done = () => void reload().then(onClose);
  return (
    <Modal title={{ on: "Turn on two-factor sign-in", off: "Turn off two-factor sign-in", codes: "New recovery codes" }[mode]} onClose={codes ? done : onClose}>
      {codes ? <Codes codes={codes} onDone={done} /> : (
        <form key={setup ? "code" : "password"} onSubmit={onSubmit} className="space-y-4">
          {setup ? (
            <><p className="text-dim">Scan this with an authenticator app, then enter the code it shows.</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={setup.image} alt="QR code for your authenticator app" width={200} height={200} className="mx-auto rounded-md" />
              <p className="text-center text-xs text-dim">Can&apos;t scan? Enter <code className="font-mono break-all text-ink select-all">{setup.secret}</code></p>
              <Field label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required /></>
          ) : <PasswordField autoComplete="current-password" hint={mode === "codes" ? "Your old recovery codes stop working." : undefined} />}
          {mode === "off" && <Field label="Two-factor code" name="code" autoComplete="one-time-code" required />}
          {error && <Alert>{error}</Alert>}
          <Button type="submit" variant={mode === "off" ? "danger" : "primary"} className="w-full" busy={busy}>{mode === "off" ? "Turn off" : setup ? "Turn on" : "Continue"}</Button>
        </form>
      )}
    </Modal>
  );
}

function SignIns() {
  const { data } = useQuery<{ sessions: { id: string; ip: string; userAgent: string; lastSeenAt: string; mfa: boolean; current: boolean }[] }>("/auth/sessions");
  const { toast } = useFeedback();
  const run = (p: Promise<unknown>) => p.then(() => refresh("/auth/sessions"), (e) => toast(message(e), "bad"));
  const name = (ua: string) => `${/Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser"} on ${/Windows/.test(ua) ? "Windows" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /Linux/.test(ua) ? "Linux" : "an unknown system"}`;
  return (
    <Card title="Where you're signed in" actions={(data?.sessions.length ?? 0) > 1 && <Button size="sm" onClick={() => run(api("POST", "/auth/sessions/revoke-others"))}>Sign out everywhere else</Button>}>
      <ul className="divide-y divide-line px-5 py-2">
        {data?.sessions.map((s) => <li key={s.id} className="flex items-center gap-3 py-3"><Laptop size={18} className="text-dim" /><div className="flex-1"><p className="font-medium">{name(s.userAgent)}</p><p className="text-xs text-dim">{s.ip}, active {timeAgo(s.lastSeenAt)}{s.mfa && ", with 2FA"}</p></div>{s.current ? <Badge tone="ok">This browser</Badge> : <Button size="sm" icon={LogOut} onClick={() => run(api("DELETE", `/auth/sessions/${s.id}`))}>Sign out</Button>}</li>)}
      </ul>
    </Card>
  );
}

export default function Page() {
  const { user, setUser } = useAccount();
  const { toast } = useFeedback();
  const { data: twoFactor } = useQuery<{ recoveryCodesLeft: number }>("/account/2fa");
  const [modal, setModal] = useState<"on" | "off" | "codes" | "delete" | null>(null);
  const profile = useSubmit(async (d) => {
    setUser((await api<{ user: User }>("PATCH", "/account", { name: d.get("name") })).user);
    toast("Saved.");
  });
  const password = useSubmit(async (d, form) => {
    await api("POST", "/account/password", { current: d.get("current"), password: d.get("password") });
    form.reset();
    refresh("/auth/sessions");
    toast("Password changed. Your other sign-ins were ended.");
  });
  const remove = useSubmit(async (d) => {
    await api("POST", "/account/delete", { password: d.get("password") });
    location.assign("/");
  });
  return (
    <><PageTitle>My Profile</PageTitle>
      <div className="max-w-2xl space-y-5">
        <Card title="Profile"><form onSubmit={profile.onSubmit} className="space-y-4 p-5"><Field label="Name" name="name" defaultValue={user.name} required maxLength={80} /><Field label="Username" value={user.username} disabled readOnly hint="Can't be changed." />{profile.error && <Alert>{profile.error}</Alert>}<Button type="submit" variant="primary" busy={profile.busy}>Save</Button></form></Card>
        <Card title="Two-factor sign-in" actions={<Badge tone={user.twoFactor ? "ok" : "warn"}>{user.twoFactor ? "On" : "Off"}</Badge>}>
          <div className="space-y-4 p-5"><p className="text-dim">{user.twoFactor ? `Signing in takes your password and a code from your phone. You have ${twoFactor?.recoveryCodesLeft ?? "some"} recovery codes left.` : "Add a code from your phone to your password. Your account can control your computers, so we strongly recommend it."}</p>
            <div className="flex gap-2">{user.twoFactor ? <><Button onClick={() => setModal("codes")}>New recovery codes</Button><Button onClick={() => setModal("off")}>Turn off</Button></> : <Button variant="primary" onClick={() => setModal("on")}>Turn on</Button>}</div></div>
        </Card>
        <Card title="Password"><form onSubmit={password.onSubmit} className="space-y-4 p-5"><PasswordField label="Current password" name="current" autoComplete="current-password" /><PasswordField label="New password" autoComplete="new-password" hint="At least 10 characters." />{password.error && <Alert>{password.error}</Alert>}<Button type="submit" variant="primary" busy={password.busy}>Change password</Button></form></Card>
        <SignIns />
        <Card title="Delete account"><div className="flex flex-wrap items-center justify-between gap-4 p-5"><p className="max-w-md text-dim">Removes your account, computers, shares and logs for good.</p><Button variant="danger" onClick={() => setModal("delete")}>Delete account</Button></div></Card>
      </div>
      {modal === "delete" && <Modal title="Delete your account?" onClose={() => setModal(null)}><form onSubmit={remove.onSubmit} className="space-y-4"><p className="text-dim">This can&apos;t be undone. Your computers are unpaired and all sessions end.</p><PasswordField autoComplete="current-password" />{remove.error && <Alert>{remove.error}</Alert>}<Button type="submit" variant="danger" className="w-full" busy={remove.busy}>Delete my account</Button></form></Modal>}
      {(modal === "on" || modal === "off" || modal === "codes") && <TwoFactor mode={modal} onClose={() => setModal(null)} />}</>
  );
}
