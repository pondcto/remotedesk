"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DevicePresence, OS, Permissions } from "@remotemorrow/protocol";

/** Where the API lives. Empty when it shares the website's address, as in development and with Docker Compose. */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
/** Full address of something the API serves, for plain links. */
export const apiLink = (path: string) => (path.startsWith("/") ? API_URL + path : path);

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api<T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      method, credentials: "include", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "network", "Can't reach RemoteMorrow. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? "Something went wrong. Please try again.");
  return data as T;
}
export const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

const listeners = new Set<(prefix: string) => void>();
/** Refetches every mounted query whose path starts with one of these. */
export const refresh = (...prefixes: string[]) => prefixes.forEach((p) => listeners.forEach((l) => l(p)));

export function useQuery<T>(path: string | null) {
  const [state, setState] = useState<{ data: T | null; error: string | null; path: string | null }>({ data: null, error: null, path: null });
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const turn = ++latest.current;
    try {
      const data = await api<T>("GET", path);
      if (turn === latest.current) setState({ data, error: null, path });
    } catch (err) {
      if (turn === latest.current) setState((s) => ({ ...s, error: message(err), path }));
    }
  }, [path]);
  useEffect(() => {
    void load();
    const onRefresh = (prefix: string) => void (path?.startsWith(prefix) && load());
    listeners.add(onRefresh);
    return () => {
      latest.current++;
      listeners.delete(onRefresh);
    };
  }, [load, path]);
  return { data: state.data, error: state.error, loading: !!path && !state.data && !state.error, reload: load };
}

export interface User { id: string; name: string; username: string; role: "user" | "admin"; twoFactor: boolean; createdAt: string }
export interface Device extends DevicePresence {
  id: string; publicId: string; name: string; tags: string[]; hostname: string; os: OS; osVersion: string; clientVersion: string; localIp: string; publicIp: string | null;
  unattended: boolean; lastSeenAt: string | null; createdAt: string; relation: "owner" | "admin" | "shared"; permissions: Permissions; ownerName: string; groupId: string | null; group: string | null;
}
export interface Group { id: string; name: string; devices: number }
export interface Share { id: string; username: string; name: string; permissions: Permissions; deviceId: string; deviceName: string; createdAt: string }
export interface AuditEvent { id: string; createdAt: string; deviceName: string | null; actorName: string; action: string; detail: string; durationMs: number | null; ip: string; status: "success" | "completed" | "denied" | "failed" }
export interface RemoteSessionRow { id: string; deviceName: string; actorName: string; kind: "owner" | "shared" | "guest"; ip: string; status: "pending" | "active" | "denied" | "ended"; endReason: string | null; bytes: number; createdAt: string; startedAt: string | null; endedAt: string | null }
export interface Installer { os: OS; kind: string; name: string; size: number; url: string }

export const timeAgo = (iso: string | null): string => {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
};
const two = (n: number) => String(n).padStart(2, "0");
export const stamp = (iso: string | number): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};
