// The part of Caddy these tests need: /api and /ws to the API, everything else to the website.
import { createServer, request } from "node:http";
import { connect } from "node:net";

/** `sockets: false` answers WebSockets the way Vercel does, which can't pass them on. */
export function createProxy(port, targets, { sockets = true } = {}) {
  const pick = (url) => (/^\/(api|ws)(\/|\?|$)/.test(url) ? targets.api : targets.web);
  const open = new Map();
  const server = createServer((req, res) => {
    open.set(res, `${req.method} ${req.url} since ${new Date().toISOString()}`);
    res.on("close", () => open.delete(res));
    // A fresh connection each time: reusing one that the other side is closing would lose the request.
    const up = request({ agent: false, host: "127.0.0.1", port: pick(req.url), path: req.url, method: req.method, headers: req.headers }, (r) => {
      const { connection: _, ...headers } = r.headers; // Describes the connection to the target, not this one.
      res.writeHead(r.statusCode, headers);
      r.pipe(res);
    });
    up.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  // Never expire idle connections. Some VPN and antivirus drivers hide the close from the browser, whose next request then hangs.
  server.keepAliveTimeout = 0;
  server.on("upgrade", (req, socket, head) => {
    if (!sockets) return socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    const up = connect(pick(req.url), "127.0.0.1", () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.reduce((s, v, i) => s + (i % 2 ? `${v}\r\n` : `${v}: `), "")}\r\n`);
      up.write(head);
      up.pipe(socket).pipe(up);
    });
    for (const s of [up, socket]) s.on("error", () => (up.destroy(), socket.destroy()));
  });
  return new Promise((done) => server.listen(port, () => done({ pending: () => [...open.values()], close: () => (server.closeAllConnections(), server.close()) })));
}
