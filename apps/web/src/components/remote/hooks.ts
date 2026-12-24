"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RpcMethod, RpcParams, RpcResults, SystemStats } from "@remotemorrow/protocol";
import { message } from "@/lib/api";
import type { RemoteSession } from "@/lib/remote/session";

export const useSession = (s: RemoteSession) => useSyncExternalStore(s.subscribe, () => s.state, () => s.state);
export const useTransfers = (s: RemoteSession) => useSyncExternalStore(s.transfers.subscribe, () => s.transfers.list, () => s.transfers.list);

/** Calls the remote computer now and then every `every` ms, never overlapping a slow answer. */
export function useRemote<M extends RpcMethod>(session: RemoteSession, method: M, params: RpcParams<M>, options: { every?: number; enabled?: boolean } = {}) {
  const { every, enabled = true } = options;
  const [state, setState] = useState<{ data: RpcResults[M] | null; error: string | null }>({ data: null, error: null });
  const key = JSON.stringify(params ?? null);
  const live = useRef(0);
  const load = useCallback(async () => {
    const turn = live.current;
    try {
      const data = await session.call(method, JSON.parse(key) ?? undefined);
      if (turn === live.current) setState({ data, error: null });
    } catch (e) {
      if (turn === live.current) setState((s) => ({ ...s, error: message(e) }));
    }
  }, [session, method, key]);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const loop = async () => {
      await load();
      if (every && !stopped) timer = setTimeout(loop, every);
    };
    void loop();
    return () => {
      stopped = true;
      live.current++;
      clearTimeout(timer);
    };
  }, [load, every, enabled]);
  return { ...state, reload: load };
}

const KEEP = 60;
export function useStats(session: RemoteSession, enabled: boolean): SystemStats[] {
  const { data } = useRemote(session, "stats.get", undefined, { every: 2000, enabled });
  const [history, setHistory] = useState<SystemStats[]>([]);
  useEffect(() => {
    if (data) setHistory((h) => [...h.slice(1 - KEEP), data]);
  }, [data]);
  return history;
}
