"use client";
import { useState } from "react";
import { History } from "lucide-react";
import { formatBytes, formatDuration } from "@remotemorrow/protocol";
import { PageTitle } from "@/components/shell";
import { Badge, Button, Card, Empty, Spinner, Table, useFeedback } from "@/components/ui";
import { api, message, refresh, stamp, useQuery, type RemoteSessionRow } from "@/lib/api";

const TONE = { active: "ok", ended: "dim", pending: "warn", denied: "bad" } as const;
const LABEL = { active: "Active", ended: "Completed", pending: "Waiting", denied: "Denied" };

export default function Page() {
  const [page, setPage] = useState(0);
  const { data, loading } = useQuery<{ sessions: RemoteSessionRow[]; more: boolean }>(`/sessions?page=${page}`);
  const { toast } = useFeedback();
  const end = (id: string) => api("POST", `/sessions/${id}/end`).then(() => refresh("/sessions"), (e) => toast(message(e), "bad"));
  return (
    <><title>Sessions Log - RemoteMorrow</title><PageTitle>Sessions Log</PageTitle>
      <Card className="p-4">
        {loading ? <Spinner /> : !data?.sessions.length ? <Empty icon={History} title="No remote sessions yet" /> : (
          <Table head={["Started", "Computer", "Connected by", "Duration", "Data", "IP Address", "Status", ""]}>
            {data.sessions.map((s) => (
              <tr key={s.id}><td className="tabular-nums">{stamp(s.startedAt ?? s.createdAt)}</td><td className="font-medium">{s.deviceName}</td><td>{s.actorName}{s.kind !== "owner" && <span className="text-dim"> ({s.kind})</span>}</td>
                <td>{s.startedAt ? formatDuration(Date.parse(s.endedAt ?? new Date().toISOString()) - Date.parse(s.startedAt)) : "-"}</td><td>{s.bytes ? formatBytes(s.bytes) : "-"}</td><td>{s.ip}</td>
                <td title={s.endReason ?? undefined}><Badge tone={s.status === "ended" && !s.startedAt ? "dim" : TONE[s.status]}>{s.status === "ended" && !s.startedAt ? "Not started" : LABEL[s.status]}</Badge></td><td>{s.status === "active" && <Button size="sm" variant="danger" onClick={() => end(s.id)}>End</Button>}</td></tr>
            ))}
          </Table>
        )}
        <Pager page={page} more={!!data?.more} onPage={setPage} />
      </Card></>
  );
}
function Pager({ page, more, onPage }: { page: number; more: boolean; onPage: (p: number) => void }) {
  if (!page && !more) return null;
  return <div className="mt-4 flex justify-end gap-2"><Button size="sm" disabled={!page} onClick={() => onPage(page - 1)}>Newer</Button><Button size="sm" disabled={!more} onClick={() => onPage(page + 1)}>Older</Button></div>;
}
