import { join } from "node:path";
import type { NextConfig } from "next";

// In production the reverse proxy sends /api and /ws straight to the API. These cover running without one.
const api = (process.env.API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
// Vercel's rewrites don't carry WebSockets, so there the page opens its socket at the API's own address. Elsewhere API_URL may be a private name.
const socket = process.env.NEXT_PUBLIC_API_URL || !process.env.VERCEL || !process.env.API_URL ? "" : api;

export default {
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // For the Docker image. Vercel packages the site in its own way.
  output: process.env.VERCEL ? undefined : "standalone",
  outputFileTracingRoot: join(import.meta.dirname, "../.."),
  transpilePackages: ["@remotemorrow/protocol"],
  poweredByHeader: false,
  env: { SOCKET_URL: socket.replace(/^http/, "ws") },
  rewrites: async () => (process.env.NEXT_PUBLIC_API_URL ? [] : [
    { source: "/api/:path*", destination: `${api}/api/:path*` },
    { source: "/ws", destination: `${api}/ws` },
    { source: "/ws/:path*", destination: `${api}/ws/:path*` },
  ]),
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(self), clipboard-write=(self), fullscreen=(self)" },
    ],
  }],
} satisfies NextConfig;
