"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeftRight, Fingerprint, LockKeyhole } from "lucide-react";
import type { Policy } from "@remotemorrow/protocol";
import { useAccount } from "@/components/account";
import { AuditCard } from "@/components/audit";
import { useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, Badge, Card, Select, Spinner, Toggle, useFeedback } from "@/components/ui";
import { api, ApiError, message, refresh, useQuery } from "@/lib/api";

function Row({ title, text, on, onChange, children }: { title: string; text?: ReactNode; on: boolean; onChange: (on: boolean) => void; children?: ReactNode }) {
  return <div className="flex gap-3"><div className="pt-0.5"><Toggle label={title} on={on} onChange={onChange} /></div><div className="min-w-0"><h3 className="font-semibold">{title}</h3>{text && <p className="text-xs text-dim">{text}</p>}{children && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-dim">{children}</div>}</div></div>;
}

export default function Page() {
  const { user } = useAccount();
  const { toast } = useFeedback();
  const { data, error } = useQuery<{ policy: Policy }>("/policy");
  const { devices } = useDevices();
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [needs2fa, setNeeds2fa] = useState(false);
  useEffect(() => { if (data) setPolicy(data.policy); }, [data]);
  const own = devices.filter((d) => d.relation === "owner"), withPin = own.filter((d) => d.unattended).length;

  async function change(patch: Partial<Policy>) {
    const before = policy;
    setPolicy({ ...policy!, ...patch });
    try {
      setPolicy((await api<{ policy: Policy }>("PATCH", "/policy", patch)).policy);
      refresh("/audit");
    } catch (e) {
      setPolicy(before);
      if (e instanceof ApiError && e.code === "needs_2fa") setNeeds2fa(true);
      else toast(message(e), "bad");
    }
  }
  if (error) return <Alert>{error}</Alert>;
  if (!policy) return <Spinner />;
  return (
    <><PageTitle>Security, Access Permissions & Session Audit</PageTitle>
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card title="Access & Consent Security Policies">
            <div className="space-y-5 p-5">
              <Row title="Auto-Approve Connections" text="Automatically grant access to anyone who connects, without requiring a PIN or someone at the computer to press Allow." on={policy.autoApprove} onChange={(autoApprove) => change({ autoApprove })} />
              <Row title="Require Local User Approval" text="Prompt the remote computer's user to accept every connection, even after a correct PIN. Computers without a PIN always prompt." on={policy.requireLocalApproval} onChange={(requireLocalApproval) => change({ requireLocalApproval })}>
                {policy.requireLocalApproval && <label className="flex flex-wrap items-center gap-2">If no response after 30s:<Select value={policy.noResponseAction} onChange={(e) => change({ noResponseAction: e.target.value as Policy["noResponseAction"] })}><option value="reject">Reject connection</option><option value="allow_with_pin">Allow if the PIN was correct</option><option value="lock">Reject and lock the screen</option></Select></label>}
              </Row>
              <div className="flex gap-3"><span className="w-7.5 shrink-0" /><div><h3 className="font-semibold">Unattended Access PIN</h3><div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-dim">Configured: <Badge tone={withPin ? "ok" : "dim"}>{withPin ? `On ${withPin} of ${own.length} computer${own.length > 1 ? "s" : ""}` : "No computers"}</Badge><Link href="/settings/unattended" className="text-blue-300 hover:underline">Manage</Link></div></div></div>
              <Row title="Strict Two-Factor Authentication (2FA)" text="Anyone signing in to control your computers must use a two-factor code." on={policy.strictTwoFactor} onChange={(strictTwoFactor) => change({ strictTwoFactor })}>
                {needs2fa && !user.twoFactor && <Alert tone="warn">Turn on two-factor sign-in for yourself first, in <Link href="/settings/profile" className="underline">My Profile</Link>.</Alert>}
              </Row>
              <Row title="Allow Clipboard Sync" on={policy.clipboardSync} onChange={(clipboardSync) => change({ clipboardSync })}>
                <label className="flex items-center gap-2">Direction:<Select value={policy.clipboardDirection} disabled={!policy.clipboardSync} onChange={(e) => change({ clipboardDirection: e.target.value as Policy["clipboardDirection"] })}><option value="bidirectional">Bidirectional</option><option value="to_remote">Only to the remote computer</option><option value="from_remote">Only from the remote computer</option></Select></label>
              </Row>
              <Row title="Inactivity Timeout" text="Disconnect sessions nobody is using." on={policy.inactivityTimeout} onChange={(inactivityTimeout) => change({ inactivityTimeout })}>
                <label className="flex items-center gap-2">Disconnect after:<Select value={policy.inactivityMinutes} disabled={!policy.inactivityTimeout} onChange={(e) => change({ inactivityMinutes: Number(e.target.value) })}>{[5, 15, 30, 60, 120, 480].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}</option>)}</Select></label>
              </Row>
            </div>
          </Card>
          <Card title="Encryption & Network Settings">
            <div className="space-y-6 p-5 [&_svg]:mt-0.5 [&_svg]:shrink-0">
              <div className="flex gap-3"><LockKeyhole size={18} className="text-ok" /><div><Badge tone="ok">End-to-End Encryption - Always on</Badge><p className="mt-2 text-xs text-dim">Screen, input and files are encrypted between the two computers (WebRTC with DTLS). Each session shows the exact cipher it negotiated.</p></div></div>
              <div className="flex gap-3"><Fingerprint size={18} className="text-blue-300" /><div><h3 className="font-semibold">Certificate</h3><p className="text-xs text-dim">Both sides create a new certificate for every session. Certificates are verified during the connection handshake.</p></div></div>
              <div className="flex gap-3"><ArrowLeftRight size={18} className="text-blue-300" /><div><h3 className="font-semibold">WebRTC direct P2P</h3><p className="text-xs text-dim">Computers connect directly when their networks allow it. Otherwise traffic goes through our relay, which can&apos;t decrypt it.</p></div></div>
            </div>
          </Card>
        </div>
        <AuditCard />
      </div></>
  );
}
