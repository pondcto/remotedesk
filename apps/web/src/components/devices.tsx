"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeftRight, Eye, Folder, Monitor, Pencil, Share2, SquareTerminal, Trash2 } from "lucide-react";
import { formatDeviceId, FULL_PERMISSIONS, PERMISSION_LABELS, VIEW_ONLY, type OS, type Permissions } from "@remotemorrow/protocol";
import { api, message, refresh, timeAgo, useQuery, type Device, type Group } from "@/lib/api";
import { useAccount } from "./account";
import { Alert, Badge, Button, buttonClass, Checkbox, cx, Dot, Field, Modal, OsIcon, Select, useFeedback, useSubmit } from "./ui";

/** The list as loaded, with live status from the socket laid over it. */
export function useDevices() {
  const { presence } = useAccount();
  const { data, error, loading } = useQuery<{ devices: Device[] }>("/devices");
  return { error, loading, devices: data?.devices.map((d) => ({ ...d, ...presence.get(d.id) })) ?? [] };
}

/** Decorative only. We don't take screenshots, so nothing on the remote screen reaches the server. */
function Wallpaper({ os }: { os: OS }) {
  return (
    <svg viewBox="0 0 276 112" preserveAspectRatio="xMidYMid slice" className="h-28 w-full rounded-md" aria-hidden>
      {os === "windows" && <><defs><linearGradient id="w1" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#bfdbfe" /><stop offset="1" stopColor="#7ba4cf" /></linearGradient><linearGradient id="w2" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#60a5fa" /><stop offset="1" stopColor="#1e3fae" /></linearGradient></defs><rect width="276" height="112" fill="url(#w1)" />{[0, 1, 2, 3, 4, 5, 6].map((i) => <ellipse key={i} cx={138 + (i - 3) * 13} cy={92} rx={20} ry={68} transform={`rotate(${(i - 3) * 24} 138 104)`} fill="url(#w2)" stroke="#93c5fd" strokeOpacity=".55" opacity=".9" />)}</>}
      {os === "linux" && <><defs><linearGradient id="l1" x1="0" y1="0" x2="1" y2=".6"><stop stopColor="#3b0d33" /><stop offset="1" stopColor="#b0432f" /></linearGradient></defs><rect width="276" height="112" fill="url(#l1)" /><rect x="72" y="16" width="132" height="82" rx="4" fill="#0b0b0d" /><rect x="72" y="16" width="132" height="9" rx="4" fill="#3f3f46" />{[0.7, 0.45, 0.82, 0.55, 0.3, 0.64, 0.2].map((l, i) => <rect key={i} x="78" y={31 + i * 9} width={114 * l} height="2.6" rx="1.3" fill={i % 3 ? "#a1a1aa" : "#4ade80"} />)}</>}
      {os === "macos" && <><defs><linearGradient id="m1" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#1e1b4b" /><stop offset=".55" stopColor="#7e22ce" /><stop offset="1" stopColor="#f0705a" /></linearGradient></defs><rect width="276" height="112" fill="url(#m1)" /><path d="M0 76Q60 34 132 70T276 46V112H0Z" fill="#4c1d95" opacity=".75" /><path d="M0 96Q80 56 160 92T276 78V112H0Z" fill="#1e1b4b" opacity=".85" /></>}
    </svg>
  );
}

function access(d: Device) {
  if (d.activeSessions.length) return { tone: "warn" as const, text: `Active session by ${d.activeSessions.map((s) => s.by).join(", ")}` };
  if (!d.online) return { tone: "dim" as const, text: `Last seen: ${timeAgo(d.lastSeenAt)}` };
  return { tone: "ok" as const, text: `Access Control: ${d.unattended ? "PIN or prompt on connect" : "Prompt user on connect"}` };
}

export function DeviceCard({ device, onManage }: { device: Device; onManage: (d: Device) => void }) {
  const status = access(device);
  const busy = device.activeSessions.length > 0;
  return (
    <article className="flex flex-col rounded-xl border border-line bg-panel p-4">
      <header className="flex items-start gap-3">
        <OsIcon os={device.os} className="mt-1 size-5.5 shrink-0" />
        <div className="min-w-0 flex-1"><h2 className="truncate text-[15px] leading-tight font-semibold" title={device.name}>{device.name}</h2><p className="truncate text-xs text-dim">({device.osVersion}){device.relation !== "owner" && ` ${device.relation === "admin" ? "owned" : "shared"} by ${device.ownerName}`}</p></div>
        <Badge tone={device.online ? "ok" : "dim"} dot>{device.online ? "Online" : "Offline"}</Badge>
      </header>
      <div className={cx("mt-3", !device.online && "opacity-40 grayscale")}><Wallpaper os={device.os} /></div>
      <p className="mt-3 flex items-center gap-2 truncate text-slate-300"><Dot tone={status.tone} />{status.text}</p>
      <footer className="mt-3 flex items-center gap-2 border-t border-line pt-3">
        {device.online ? <Link href={`/connect/${device.id}`} target="_blank" className={cx(buttonClass("primary"), "flex-1")}>{busy ? <Eye size={16} /> : <ArrowLeftRight size={16} />}{busy ? "View / Join" : "Connect (Remote Control)"}</Link> : <Button className="flex-1" disabled>Offline</Button>}
        <button type="button" aria-label={`Options for ${device.name}`} className="grid size-9 place-items-center rounded-md text-lg leading-none text-dim hover:bg-panel-2 hover:text-ink" onClick={() => onManage(device)}>&middot;&middot;&middot;</button>
      </footer>
    </article>
  );
}

export function ManageDevice({ device, onClose }: { device: Device; onClose: () => void }) {
  const { toast, confirm } = useFeedback();
  const [view, setView] = useState<"menu" | "edit" | "share">("menu");
  const own = device.relation === "owner";
  const item = "flex w-full items-center gap-3 rounded-md px-3 py-2.5 hover:bg-panel-2";
  async function remove() {
    onClose();
    if (!(await confirm({ title: `Remove ${device.name}?`, body: "Sessions on it end now, people you shared it with lose access, and it has to be paired again to come back.", confirm: "Remove computer", danger: true }))) return;
    await api("DELETE", `/devices/${device.id}`).then(() => toast(`${device.name} was removed.`), (e) => toast(message(e), "bad"));
    refresh("/devices", "/overview");
  }
  if (view === "edit") return <EditDevice device={device} onClose={onClose} />;
  if (view === "share") return <ShareDevice devices={[device]} onClose={onClose} />;
  return (
    <Modal title={device.name} onClose={onClose}>
      <dl className="mb-4 grid grid-cols-[7rem_1fr] gap-y-1.5 text-[13px] [&>dt]:text-dim">
        <dt>ID</dt><dd>{formatDeviceId(device.publicId)}</dd><dt>Hostname</dt><dd>{device.hostname}</dd><dt>System</dt><dd>{device.osVersion}</dd><dt>Local address</dt><dd>{device.localIp || "Unknown"}</dd>
        {device.publicIp && <><dt>Public address</dt><dd>{device.publicIp}</dd></>}<dt>Host version</dt><dd>{device.clientVersion}</dd>{device.group && <><dt>Group</dt><dd>{device.group}</dd></>}{device.tags.length > 0 && <><dt>Tags</dt><dd>{device.tags.join(", ")}</dd></>}
      </dl>
      <div className="border-t border-line pt-2">
        {device.online && <><Link className={item} href={`/connect/${device.id}?view=files`}><Folder size={17} />Transfer files</Link><Link className={item} href={`/connect/${device.id}?view=terminal`}><SquareTerminal size={17} />Terminal and diagnostics</Link></>}
        {own && <><button type="button" className={item} onClick={() => setView("edit")}><Pencil size={17} />Rename, group and tags</button><button type="button" className={item} onClick={() => setView("share")}><Share2 size={17} />Share access</button><button type="button" className={cx(item, "text-bad")} onClick={remove}><Trash2 size={17} />Remove computer</button></>}
      </div>
    </Modal>
  );
}

export function GroupSelect({ value, onChange, id }: { value: string; onChange: (id: string) => void; id?: string }) {
  const { data } = useQuery<{ groups: Group[] }>("/groups");
  const { toast } = useFeedback();
  const [adding, setAdding] = useState(false);
  async function add(name: string) {
    if (!name.trim()) return setAdding(false);
    try {
      const { group } = await api<{ group: Group }>("POST", "/groups", { name });
      refresh("/groups");
      onChange(group.id);
      setAdding(false);
    } catch (e) {
      toast(message(e), "bad");
    }
  }
  if (adding) return <input autoFocus aria-label="New group name" placeholder="New group name, then Enter" maxLength={40} className="w-full rounded-md border border-blue-hi bg-field/70 px-3 py-2" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(e.currentTarget.value); } if (e.key === "Escape") setAdding(false); }} onBlur={(e) => add(e.currentTarget.value)} />;
  return (
    <Select id={id} aria-label="Group" className="w-full !py-2" value={value} onChange={(e) => (e.target.value === "+" ? setAdding(true) : onChange(e.target.value))}>
      <option value="">No group</option>{data?.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}<option value="+">New group...</option>
    </Select>
  );
}

function EditDevice({ device, onClose }: { device: Device; onClose: () => void }) {
  const [group, setGroup] = useState(device.groupId ?? "");
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    const tags = [...new Set(String(d.get("tags")).split(",").map((t) => t.trim()).filter(Boolean))];
    await api("PATCH", `/devices/${device.id}`, { name: d.get("name"), groupId: group || null, tags });
    refresh("/devices", "/groups");
    onClose();
  });
  return (
    <Modal title="Edit computer" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Name" name="name" defaultValue={device.name} required maxLength={60} />
        <div><span className="mb-1.5 block font-medium">Group</span><GroupSelect value={group} onChange={setGroup} /></div>
        <Field label="Tags" name="tags" defaultValue={device.tags.join(", ")} hint="Separate with commas. You can search by tag." />
        {error && <Alert>{error}</Alert>}
        <Button type="submit" variant="primary" busy={busy} className="w-full">Save</Button>
      </form>
    </Modal>
  );
}

export function PermissionBoxes({ value, onChange, allowed = FULL_PERMISSIONS }: { value: Permissions; onChange: (p: Permissions) => void; allowed?: Permissions }) {
  return (
    <div className="space-y-2">
      {(Object.keys(PERMISSION_LABELS) as (keyof Permissions)[]).filter((k) => allowed[k]).map((k) => (
        <Checkbox key={k} label={PERMISSION_LABELS[k]} checked={value[k] && (k !== "blockInput" || value.control)} disabled={k === "blockInput" && !value.control} onChange={(e) => onChange({ ...value, [k]: e.target.checked })} />
      ))}
    </div>
  );
}

export function ShareDevice({ devices, onClose }: { devices: Device[]; onClose: () => void }) {
  const { toast } = useFeedback();
  const [permissions, setPermissions] = useState<Permissions>({ ...VIEW_ONLY, control: true, clipboard: true });
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    await api("POST", "/shares", { deviceId: d.get("device") ?? devices[0]!.id, username: d.get("username"), permissions });
    toast(`Shared with ${d.get("username")}.`);
    refresh("/shares");
    onClose();
  });
  return (
    <Modal title={devices.length === 1 ? `Share ${devices[0]!.name}` : "Share a computer"} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {devices.length > 1 && <label className="block font-medium">Computer<Select name="device" className="mt-1.5 w-full !py-2">{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></label>}
        <Field label="Their username" name="username" autoComplete="off" autoCapitalize="none" spellCheck={false} required maxLength={32} autoFocus hint="They need an account here first." />
        <fieldset><legend className="mb-2 font-medium">They may</legend><PermissionBoxes value={permissions} onChange={setPermissions} /></fieldset>
        <p className="text-xs text-dim">They can always see the screen. Each connection still needs your PIN or someone at the computer. File transfer and system tools reach everything the signed-in user can.</p>
        {error && <Alert>{error}</Alert>}
        <Button type="submit" variant="primary" icon={Share2} busy={busy} className="w-full">Share access</Button>
      </form>
    </Modal>
  );
}

export const NoDevices = () => (
  <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-line px-6 py-16 text-center">
    <Monitor size={34} className="text-slate-500" /><h2 className="text-base font-semibold">Add your first computer</h2>
    <p className="max-w-sm text-dim">Install RemoteMorrow Host on a computer you want to control and pair it with a code. It shows up here right away.</p>
    <Link href="/add-device" className={buttonClass("primary")}>Add Device</Link>
  </div>
);
