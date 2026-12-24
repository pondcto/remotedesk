import type { ReactNode } from "react";
import { AccountProvider } from "@/components/account";

export default function AppLayout({ children }: { children: ReactNode }) {
  return <AccountProvider>{children}</AccountProvider>;
}
