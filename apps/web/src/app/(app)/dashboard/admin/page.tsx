"use client";
import Link from "next/link";
import { useDeferredValue, useMemo, useState } from "react";
import { ArrowLeftRight, Eye, Search, Share2 } from "lucide-react";
import { formatDeviceId, FULL_PERMISSIONS, VIEW_ONLY, type Permissions } from "@remotemorrow/protocol";
import { useAccount } from "@/components/account";
import { PermissionBoxes, useDevices } from "@/components/devices";
import { PageTitle } from "@/components/shell";
import { Alert, Badge, Button, buttonClass, Card, cx, Empty, Field, Input, Modal, OsIcon, Spinner, Table, useFeedback, useSubmit } from "@/components/ui";
import { api, message, refresh, stamp, timeAgo, useQuery, type Device } from "@/lib/api";

interface Row { id: string; name: string; username: string; role: "user" | "admin"; createdAt: string; disabledAt: string | null; twoFactor: boolean; devices: number }

function GrantAccess({ device, onClose }: { device: Device; onClose: () => void }) {
  const { toast } = useFeedback();
  const [permissions, setPermissions] = useState<Permissions>({ ...FULL_PERMISSIONS });
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api("POST", "/shares", { deviceId: device.id, username: d.get("username"), permissions });
    toast(`Access granted on ${device.name}.`);
    refresh("/devices", "/shares");
    onClose();
  });
  return (
    <Modal title={`Grant access to ${device.name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Username" name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={32} autoFocus hint="They need an account on this site." />
        <fieldset><legend className="mb-2 font-medium">Permissions</legend><PermissionBoxes value={permissions} onChange={setPermissions} /></fieldset>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" variant="primary" icon={Share2} busy={busy} className="w-full">Grant access</Button>
      </form>
    </Modal>
  );
}

export default function Page() {
  const { user: me } = useAccount();
  const { toast, confirm } = useFeedback();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [link, setLink] = useState<{ username: string; url: string } | null>(null);
  const query = useDeferredValue(q);
  const { data: totals } = useQuery<{ users: number; devices: number; sessions: number; live: { hosts: number; clients: number; sessions: number } }>(me.role === "admin" ? "/admin/overview" : null);
  const { data, loading, error } = useQuery<{ users: Row[]; more: boolean }>(me.role === "admin" ? `/admin/users?q=${encodeURIComponent(query)}&page=${page}` : null);
  if (me.role !== "admin") return <Alert>Administrators only.</Alert>;
  async function change(u: Row, body: object, title: string, text: string, danger = false) {
    if (!(await confirm({ title, body: text, confirm: "Confirm", danger }))) return;
    await api("PATCH", `/admin/users/${u.id}`, body).then(() => refresh("/admin"), (e) => toast(message(e), "bad"));
  }
  async function resetLink(u: Row) {
    if (!(await confirm({ title: "Create a reset link?", body: `Whoever opens it can set a new password for ${u.username}. Give it to that person only. It works once, for one hour.`, confirm: "Create link" }))) return;
    await api<{ url: string }>("POST", `/admin/users/${u.id}/reset-link`).then(({ url }) => setLink({ username: u.username, url }), (e) => toast(message(e), "bad"));
  }
  const { devices, loading: devicesLoading } = useDevices();
  const [sharing, setSharing] = useState<Device | null>(null);
  const [dq, setDq] = useState("");
  const shownDevices = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    return devices.filter((d) => !needle || [d.name, d.hostname, d.localIp, d.publicIp, d.ownerName, d.osVersion].some((v) => v?.toLowerCase().includes(needle)));
  }, [devices, dq]);
  const cells: [string, string | number][] = totals ? [["Accounts", totals.users], ["Computers", totals.devices], ["Sessions ever", totals.sessions], ["Computers online", totals.live.hosts], ["Browsers online", totals.live.clients], ["Sessions running", totals.live.sessions]] : [];
  return (
    <><title>Admin Panel - RemoteMorrow</title><PageTitle>Admin Panel</PageTitle>
      <dl className="mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">{cells.map(([k, v]) => <div key={k} className="bg-panel p-4"><dt className="text-xs text-dim">{k}</dt><dd className="text-lg font-semibold">{v}</dd></div>)}</dl>
      <Card title="Accounts" actions={<Input type="search" aria-label="Search accounts" placeholder="Search name or username" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} className="!w-64" />}>
        <div className="p-4">
          {loading ? <Spinner /> : error ? <Alert>{error}</Alert> : (
            <Table head={["Name", "Username", "Joined", "Computers", "2FA", "Status", ""]}>
              {data!.users.map((u) => (
                <tr key={u.id}><td className="font-medium">{u.name}</td><td>{u.username}</td><td className="whitespace-nowrap tabular-nums">{stamp(u.createdAt).slice(0, 10)}</td><td>{u.devices}</td><td>{u.twoFactor ? "On" : <span className="text-dim">Off</span>}</td>
                  <td>{u.disabledAt ? <Badge tone="bad">Disabled</Badge> : u.role === "admin" ? <Badge tone="ok">Admin</Badge> : <Badge>Active</Badge>}</td>
                  <td><span className="flex justify-end gap-2">{u.id !== me.id && <>{u.role !== "admin" && <Button size="sm" onClick={() => resetLink(u)}>Reset link</Button>}<Button size="sm" onClick={() => change(u, { role: u.role === "admin" ? "user" : "admin" }, u.role === "admin" ? "Remove administrator?" : "Make administrator?", `${u.username} will ${u.role === "admin" ? "lose" : "get"} access to this panel.`)}>{u.role === "admin" ? "Remove admin" : "Make admin"}</Button>
                    <Button size="sm" variant={u.disabledAt ? "outline" : "danger"} onClick={() => change(u, { disabled: !u.disabledAt }, u.disabledAt ? "Enable account?" : "Disable account?", u.disabledAt ? `${u.username} can sign in again.` : `${u.username} is signed out and their computers go offline.`, !u.disabledAt)}>{u.disabledAt ? "Enable" : "Disable"}</Button></>}</span></td></tr>
              ))}
            </Table>
          )}
          {(page > 0 || data?.more) && <div className="mt-4 flex justify-end gap-2"><Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>Newer</Button><Button size="sm" disabled={!data?.more} onClick={() => setPage(page + 1)}>Older</Button></div>}
        </div>
      </Card>
      <Card title="All Computers" className="mt-5" actions={<Input type="search" aria-label="Search computers" placeholder="Search by name, IP, or owner" value={dq} onChange={(e) => setDq(e.target.value)} className="!w-64" />}>
        <div className="p-4">
          {devicesLoading ? <Spinner /> : !shownDevices.length ? <Empty icon={Search} title="No computers found" /> : (
            <Table head={["Computer", "Owner", "ID", "Address", "Status", ""]}>
              {shownDevices.map((d) => (
                <tr key={d.id}>
                  <td><span className="flex items-center gap-2.5"><OsIcon os={d.os} className="size-4 shrink-0" /><span><span className="block font-medium">{d.name}</span><span className="text-xs text-dim">{d.osVersion}</span></span></span></td>
                  <td>{d.ownerName}</td>
                  <td className="tabular-nums">{formatDeviceId(d.publicId)}</td>
                  <td>{d.localIp}</td>
                  <td>{d.online ? <Badge tone="ok" dot>Online</Badge> : <span className="text-dim">Seen {timeAgo(d.lastSeenAt)}</span>}</td>
                  <td><span className="flex justify-end gap-2"><Button size="sm" onClick={() => setSharing(d)}>Grant Access</Button>{d.online && <Link href={`/connect/${d.id}`} target="_blank" className={buttonClass("primary", "sm")}>{d.activeSessions.length ? <><Eye size={14} />View</> : <><ArrowLeftRight size={14} />Connect</>}</Link>}</span></td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      </Card>
      {sharing && <GrantAccess device={sharing} onClose={() => setSharing(null)} />}
      {link && <Modal title={`Reset link for ${link.username}`} onClose={() => setLink(null)}><p className="mb-3 text-dim">It works once, for one hour, and isn&apos;t shown again.</p><code data-testid="reset-link" className="block rounded-md bg-page p-3 font-mono text-xs break-all select-all">{link.url}</code><Button variant="primary" className="mt-4 w-full" onClick={() => navigator.clipboard.writeText(link.url).then(() => toast("Link copied."), () => toast("Couldn't copy. Select the link instead.", "bad"))}>Copy link</Button></Modal>}</>
  );
}
