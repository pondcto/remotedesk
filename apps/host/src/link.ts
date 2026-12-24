import WebSocket from "ws";
import type { HostToServer, ServerToHost } from "@remotemorrow/protocol";

/** The host's connection to the server. Reconnects by itself until told to stop. */
export class Link {
  #server: string;
  #ws: WebSocket | null = null;
  #token: string | null = null;
  #retry: NodeJS.Timeout | null = null;
  #attempt = 0;
  #unsent: HostToServer[] = [];
  #watchdog: NodeJS.Timeout | null = null;
  #on: { message(m: ServerToHost): void; status(online: boolean): void; rejected(): void };

  constructor(server: string, on: { message(m: ServerToHost): void; status(online: boolean): void; rejected(): void }) {
    this.#server = server;
    this.#on = on;
  }

  start(token: string): void {
    this.stop();
    this.#token = token;
    this.#attempt = 0;
    this.#connect();
  }
  stop(): void {
    this.#token = null;
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    this.#drop();
  }
  /** For resume from sleep, when the old socket is dead but doesn't know it yet. */
  reconnect(): void {
    if (!this.#token) return;
    this.start(this.#token);
  }
  send(message: HostToServer): void {
    if (this.#ws?.readyState === WebSocket.OPEN) return this.#ws.send(JSON.stringify(message));
    // The log must not have holes just because the server was out of reach. Everything else is stale by then.
    const lasting = message.type === "audit" || (message.type === "session.state" && message.state !== "active");
    if (lasting && this.#unsent.length < 1000) this.#unsent.push(message);
  }

  #drop(): void {
    const ws = this.#ws;
    this.#ws = null;
    if (this.#watchdog) clearTimeout(this.#watchdog);
    if (!ws) return;
    ws.removeAllListeners();
    ws.on("error", () => {}); // Terminating a socket that is still connecting raises one.
    ws.terminate();
    this.#on.status(false);
  }

  #connect(): void {
    const ws = new WebSocket(`${this.#server.replace(/^http/, "ws")}/ws/host`, { headers: { authorization: `Bearer ${this.#token}` }, handshakeTimeout: 15_000 });
    this.#ws = ws;
    // The server pings every 10 seconds. Silence means the connection is gone even if TCP hasn't noticed.
    const alive = () => {
      if (this.#watchdog) clearTimeout(this.#watchdog);
      this.#watchdog = setTimeout(() => this.#lost(), 35_000);
    };
    ws.on("open", () => {
      this.#attempt = 0;
      alive();
      for (const m of this.#unsent.splice(0)) ws.send(JSON.stringify(m));
      this.#on.status(true);
    });
    ws.on("ping", alive);
    ws.on("message", (data) => {
      alive();
      this.#on.message(JSON.parse(data.toString()) as ServerToHost);
    });
    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401) {
        this.stop();
        this.#on.rejected();
      } else this.#lost();
    });
    ws.on("error", () => this.#lost());
    ws.on("close", () => this.#lost());
  }

  #lost(): void {
    this.#drop();
    if (!this.#token || this.#retry) return;
    // Spread out, so every host doesn't return at the same instant after a server restart.
    const delay = Math.min(30_000, 1000 * 2 ** this.#attempt++) * (0.5 + Math.random() / 2);
    this.#retry = setTimeout(() => {
      this.#retry = null;
      this.#connect();
    }, delay);
  }
}
