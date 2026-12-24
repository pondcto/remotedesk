"use client";
import Link from "next/link";
import { useState } from "react";
import { Trash2, Webhook } from "lucide-react";
import { PageTitle } from "@/components/shell";
import { Alert, Button, Card, Empty, Field, IconButton, Modal, Table, Toggle, useFeedback, useSubmit } from "@/components/ui";
import { api, message, refresh, timeAgo, useQuery } from "@/lib/api";

interface Hook { id: string; url: string; active: boolean; lastStatus: string | null; lastDeliveryAt: string | null }

export default function Page() {
  const { data } = useQuery<{ webhooks: Hook[] }>("/webhooks");
  const { toast, confirm } = useFeedback();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const { busy, error, onSubmit } = useSubmit(async (d) => {
    setSecret((await api<{ secret: string }>("POST", "/webhooks", { url: d.get("url") })).secret);
    refresh("/webhooks");
  });
  const run = (p: Promise<unknown>) => p.then(() => refresh("/webhooks"), (e) => toast(message(e), "bad"));
  async function test(id: string) {
    setTesting(id);
    await run(api<{ status: string }>("POST", `/webhooks/${id}/test`).then(({ status }) => toast(`Test sent: ${status}`, status.startsWith("HTTP 2") ? "ok" : "bad")));
    setTesting(null);
  }
  const close = () => { setAdding(false); setSecret(null); };
  return (
    <><PageTitle actions={<Button variant="primary" onClick={() => setAdding(true)}>Add webhook</Button>}>Integrations</PageTitle>
      <Card title="Webhooks">
        <div className="space-y-4 p-5"><p className="max-w-2xl text-dim">Get a signed request at your own address when a session starts, ends or is refused, or a computer is added or removed. <Link href="/docs#webhooks" className="text-blue-300 hover:underline">How to check signatures</Link></p>
          {data && !data.webhooks.length ? <Empty icon={Webhook} title="No webhooks yet" /> : (
            <Table head={["Address", "Last delivery", "Active", ""]}>{data?.webhooks.map((h) => <tr key={h.id}><td className="max-w-80 truncate font-mono text-xs" title={h.url}>{h.url}</td><td>{h.lastDeliveryAt ? `${h.lastStatus}, ${timeAgo(h.lastDeliveryAt)}` : <span className="text-dim">None yet</span>}</td><td><Toggle label="Active" on={h.active} onChange={(active) => run(api("PATCH", `/webhooks/${h.id}`, { active }))} /></td>
              <td><span className="flex justify-end gap-2"><Button size="sm" busy={testing === h.id} onClick={() => test(h.id)}>Send test</Button><IconButton icon={Trash2} label="Delete webhook" onClick={async () => { if (await confirm({ title: "Delete webhook?", body: h.url, confirm: "Delete", danger: true })) void run(api("DELETE", `/webhooks/${h.id}`)); }} /></span></td></tr>)}</Table>
          )}</div>
      </Card>
      {adding && <Modal title={secret ? "Signing secret" : "Add webhook"} onClose={close}>{secret ? <div className="space-y-4"><p className="text-dim">Use this to check that requests come from us. It won&apos;t be shown again.</p><code className="block rounded-md bg-page p-3 font-mono text-xs break-all select-all">{secret}</code><Button variant="primary" className="w-full" onClick={close}>Done</Button></div> : <form onSubmit={onSubmit} className="space-y-4"><Field label="Address" name="url" type="url" placeholder="https://example.com/hooks/remotemorrow" required pattern="https://.*" title="An https:// address" autoFocus />{error && <Alert>{error}</Alert>}<Button type="submit" variant="primary" className="w-full" busy={busy}>Add webhook</Button></form>}</Modal>}</>
  );
}
