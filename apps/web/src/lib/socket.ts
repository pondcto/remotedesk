import type { ClientToServer, ServerToClient } from "@remotemorrow/protocol";
import { API_URL, api } from "./api";

/** Set where the socket has to go to another site than the page's, which gets no cookies. A one-time pass takes their place. */
const SOCKET_URL = process.env.SOCKET_URL ?? "";
const CONNECT_WITHIN = 8_000;
/** The server says something at least every 10 seconds. */
const QUIET_LIMIT = 35_000;

type Listener = (message: ServerToClient) => void;

/** The page's one connection to the server. Reconnects until closed, and holds messages sent while it's down. */
export class Socket {
  #ws: WebSocket | null = null;
  #listeners = new Set<Listener>();
  #openListeners = new Set<() => void>();
  #queue: ClientToServer[] = [];
  #attempt = 0;
  /** Counts tries, so that a pass arriving late for an abandoned one is ignored. */
  #turn = 0;
  #watchdog: ReturnType<typeof setTimeout> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #path: string;
  #onSignedOut: () => void;

  constructor(path: "/ws" | "/ws?guest=1", onSignedOut: () => void) {
    this.#path = path;
    this.#onSignedOut = onSignedOut;
    this.#connect();
    addEventListener("online", this.#now);
  }

  #now = () => {
    if (this.#ws || this.#closed) return;
    clearTimeout(this.#timer);
    this.#connect();
  };

  /** Gives up on a connection that has gone quiet. Browsers can leave one hanging for minutes after sleep or a network change. */
  #expect(ws: WebSocket, ms: number): void {
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => {
      if (this.#ws !== ws || this.#closed) return;
      this.#ws = null; // Whatever it still says no longer counts.
      ws.close();
      this.#retry();
    }, ms);
  }
  #retry(): void {
    this.#turn++;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#connect(), Math.min(15_000, 500 * 2 ** this.#attempt++) * (0.5 + Math.random() / 2));
  }

  #connect(): void {
    if (!SOCKET_URL) return this.#open(`${(API_URL || location.origin).replace(/^http/, "ws")}${this.#path}`);
    const turn = ++this.#turn;
    const current = () => turn === this.#turn && !this.#closed;
    clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => current() && this.#retry(), CONNECT_WITHIN);
    const guest = this.#path.includes("?");
    api<{ pass: string }>("POST", "/socket-pass", { guest }).then(
      ({ pass }) => current() && this.#open(`${SOCKET_URL}${this.#path}${guest ? "&" : "?"}pass=${pass}`),
      () => current() && this.#retry(),
    );
  }
  #open(url: string): void {
    const ws = new WebSocket(url);
    this.#ws = ws;
    this.#expect(ws, CONNECT_WITHIN);
    ws.onopen = () => {
      if (this.#ws !== ws) return ws.close();
      this.#attempt = 0;
      this.#expect(ws, QUIET_LIMIT);
      // Resuming comes first, so queued signals find their session again.
      this.#openListeners.forEach((l) => l());
      for (const m of this.#queue.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = ({ data }) => {
      if (this.#ws !== ws) return;
      this.#expect(ws, QUIET_LIMIT);
      const message = JSON.parse(data) as ServerToClient;
      this.#listeners.forEach((l) => l(message));
    };
    ws.onclose = ({ code }) => {
      if (this.#ws !== ws || this.#closed) return;
      this.#ws = null;
      if (code === 4401) return this.#onSignedOut();
      this.#retry();
    };
  }

  get connected(): boolean {
    return this.#ws?.readyState === WebSocket.OPEN;
  }
  send(message: ClientToServer): void {
    if (this.connected) this.#ws!.send(JSON.stringify(message));
    else if (this.#queue.length < 200) this.#queue.push(message);
  }
  on(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  onOpen(listener: () => void): () => void {
    this.#openListeners.add(listener);
    return () => void this.#openListeners.delete(listener);
  }
  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#watchdog);
    removeEventListener("online", this.#now);
    this.#ws?.close();
  }
}
