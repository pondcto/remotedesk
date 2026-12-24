"use client";
import { useDeferredValue, useState } from "react";
import { Download, FileText } from "lucide-react";
import { formatDuration } from "@remotemorrow/protocol";
import { apiLink, stamp, useQuery, type AuditEvent } from "@/lib/api";
import { Badge, Button, buttonClass, Card, Empty, Input, Spinner, Table } from "./ui";

const TONE = { success: "ok", completed: "dim", denied: "warn", failed: "bad" } as const;

export function AuditCard({ full }: { full?: boolean }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const query = useDeferredValue(q);
  const { data, loading } = useQuery<{ events: AuditEvent[]; more: boolean }>(`/audit?page=${page}&q=${encodeURIComponent(query)}`);
  const events = full ? data?.events : data?.events.slice(0, 8);
  return (
    <Card title="Session Audit & Activity Logs" actions={
      <div className="flex flex-wrap items-center gap-2">
        {full && <Input type="search" aria-label="Search the log" placeholder="Search" className="!w-48 !py-1.5" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />}
        <span className="flex items-center gap-1.5 text-dim"><Download size={15} />Download Audit Log</span>
        {(["csv", "pdf"] as const).map((f) => <a key={f} href={apiLink(`/api/audit/export?format=${f}`)} download className={buttonClass("outline", "sm")}>{f.toUpperCase()}</a>)}
      </div>
    }>
      <div className="p-4">
        {loading ? <Spinner /> : !events?.length ? <Empty icon={FileText} title={q ? "Nothing matches" : "Nothing logged yet"} /> : (
          <Table head={["Timestamp", "Device", "Remote User", "Action", "Duration", "IP Address", "Status"]}>
            {events.map((e) => (
              <tr key={e.id}><td className="whitespace-nowrap tabular-nums">{stamp(e.createdAt)}</td><td>{e.deviceName ?? <span className="text-dim">Account</span>}</td><td>{e.actorName}</td>
                <td className="max-w-80"><span className="block">{e.action}</span>{e.detail && <span className="block truncate text-xs text-dim" title={e.detail}>{e.detail}</span>}</td>
                <td className="whitespace-nowrap">{e.durationMs === null ? "-" : formatDuration(e.durationMs)}</td><td>{e.ip}</td><td><Badge tone={TONE[e.status]}>{e.status[0]!.toUpperCase() + e.status.slice(1)}</Badge></td></tr>
            ))}
          </Table>
        )}
        {full && (page > 0 || data?.more) && <div className="mt-4 flex justify-end gap-2"><Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>Newer</Button><Button size="sm" disabled={!data?.more} onClick={() => setPage(page + 1)}>Older</Button></div>}
      </div>
    </Card>
  );
}
