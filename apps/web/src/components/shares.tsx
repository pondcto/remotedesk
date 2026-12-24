"use client";
import { UserMinus, Users } from "lucide-react";
import { PERMISSION_LABELS, type Permissions } from "@remotemorrow/protocol";
import { api, message, refresh, useQuery, type Share } from "@/lib/api";
import { Button, Empty, Table, useFeedback } from "./ui";

const SHORT: Record<keyof Permissions, string> = { control: "control", clipboard: "clipboard", files: "files", audio: "audio", system: "system tools", blockInput: "block input" };
export const summary = (p: Permissions) => ["View", ...(Object.keys(PERMISSION_LABELS) as (keyof Permissions)[]).filter((k) => p[k]).map((k) => SHORT[k])].join(", ");

export function ShareTable() {
  const { data } = useQuery<{ shares: Share[] }>("/shares");
  const { toast, confirm } = useFeedback();
  async function remove(s: Share) {
    if (!(await confirm({ title: "Remove access?", body: `${s.name} can no longer connect to ${s.deviceName}. If they're connected now, the session ends.`, confirm: "Remove access", danger: true }))) return;
    await api("DELETE", `/shares/${s.id}`).then(() => toast("Access removed."), (e) => toast(message(e), "bad"));
    refresh("/shares");
  }
  if (!data) return null;
  if (!data.shares.length) return <Empty icon={Users} title="You haven't shared any computers" />;
  return <Table head={["Person", "Computer", "May do", ""]}>{data.shares.map((s) => <tr key={s.id}><td><span className="block font-medium">{s.name}</span><span className="text-xs text-dim">{s.username}</span></td><td>{s.deviceName}</td><td className="text-dim">{summary(s.permissions)}</td><td className="text-right"><Button size="sm" icon={UserMinus} onClick={() => remove(s)}>Remove</Button></td></tr>)}</Table>;
}
