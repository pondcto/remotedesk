import { AuditCard } from "@/components/audit";
import { PageTitle } from "@/components/shell";

export default function Page() {
  return <><PageTitle>Session Audit Logs</PageTitle><AuditCard full /></>;
}
