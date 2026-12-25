"use client";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { DevicePresence } from "@remotemorrow/protocol";
import { api, message, refresh, type User } from "@/lib/api";
import { Socket } from "@/lib/socket";
import { Alert, Button, Spinner } from "./ui";

interface Account {
  user: User; setUser: (user: User) => void; signOut: () => Promise<void>; socket: Socket; presence: Map<string, DevicePresence>; onlineClients: number;
}
const AccountContext = createContext<Account>(null!);
export const useAccount = () => useContext(AccountContext);

/** Wraps every signed-in page: loads the account, keeps one live connection, and sends visitors to sign in. */
export function AccountProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState("");
  const [socket, setSocket] = useState<Socket | null>(null);
  const [presence, setPresence] = useState(new Map<string, DevicePresence>());
  const [onlineClients, setOnlineClients] = useState(1);

  const load = useCallback(async () => {
    setError("");
    try {
      const { user } = await api<{ user: User | null }>("GET", "/auth/me");
      if (user) setUser(user);
      else router.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
    } catch (err) {
      setError(message(err));
    }
  }, [router]);
  useEffect(() => void load(), [load]);

  const id = user?.id;
  useEffect(() => {
    if (!id) return;
    const s = new Socket("/ws", () => location.assign("/login"));
    setSocket(s);
    const off = s.on((m) => {
      if (m.type === "hello") {
        setPresence(new Map(m.presence.map((p) => [p.deviceId, p])));
        setOnlineClients(m.onlineClients);
        refresh("/devices", "/overview"); // Something may have changed while this page was offline.
      } else if (m.type === "presence") {
        setPresence((old) => new Map(old).set(m.presence.deviceId, m.presence));
        refresh("/overview", "/sessions");
      } else if (m.type === "clients") setOnlineClients(m.onlineClients);
      else if (m.type === "devices.changed" || m.type === "paired") refresh("/devices", "/overview", "/groups", "/shares");
    });
    return () => {
      off();
      s.close();
    };
  }, [id]);

  const signOut = useCallback(async () => {
    socket?.close(); // The server ends it too, which would send this page to sign in again.
    await api("POST", "/auth/logout").catch(() => {});
    location.assign("/");
  }, [socket]);
  const value = useMemo(() => user && socket && { user, setUser, signOut, socket, presence, onlineClients }, [user, socket, presence, onlineClients, signOut]);
  if (error) return <div className="mx-auto mt-24 max-w-sm space-y-3 text-center"><Alert>{error}</Alert><Button onClick={load}>Try again</Button></div>;
  if (!value) return <Spinner />;
  return <AccountContext.Provider value={value} key={path.startsWith("/connect") ? "connect" : "app"}>{children}</AccountContext.Provider>;
}
