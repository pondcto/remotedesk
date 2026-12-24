import { randomBytes } from "node:crypto";
import { z } from "zod";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().default(4000),
  PUBLIC_URL: z.url().default("http://localhost:3000"),
  /** Leave unset outside production to use an embedded PostgreSQL (PGlite) in DATA_DIR. */
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default(".data/db"),
  APP_SECRET: z.string().min(32).optional(),
  TRUST_PROXY: bool.default(false),
  /** For hosting that names the visitor's address in a header of its own, such as Railway's x-real-ip. Only set it where the host always overwrites that header. */
  CLIENT_IP_HEADER: z.string().toLowerCase().optional(),
  /** A username. Writes a one-time password reset link for it to the log when the server starts: the way back in for an administrator. */
  RESET_PASSWORD_FOR: z.string().trim().toLowerCase().optional(),
  ALLOW_SIGNUP: bool.default(true),
  STUN_URLS: z.string().default("stun:stun.l.google.com:19302"),
  TURN_URLS: z.string().default(""),
  TURN_SECRET: z.string().optional(),
  /** Turns on the built-in relay, on this TCP port. For hosting without UDP, where coturn can't run. */
  RELAY_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** host:port under which the internet reaches RELAY_PORT. Railway's TCP proxy fills this in by itself. */
  RELAY_ADDRESS: z.string().regex(/^[\w.-]+:\d+$/).optional(),
  RAILWAY_TCP_PROXY_DOMAIN: z.string().optional(),
  RAILWAY_TCP_PROXY_PORT: z.string().optional(),
  DOWNLOADS_DIR: z.string().default("../../downloads"),
  /** "owner/name" of a public GitHub repository whose latest release holds the installers. Replaces DOWNLOADS_DIR. */
  DOWNLOADS_GITHUB_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "silent"]).default("info"),
});

const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

export function loadConfig(source: Record<string, string | undefined> = process.env) {
  // Compose passes unset variables through as empty strings.
  const env = Env.parse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== "")));
  const production = env.NODE_ENV === "production";
  if (production) {
    const missing = (["DATABASE_URL", "APP_SECRET"] as const).filter((k) => !env[k]);
    if (missing.length) throw new Error(`Missing required settings in production: ${missing.join(", ")}`);
    if (!env.PUBLIC_URL.startsWith("https://")) throw new Error("PUBLIC_URL must use https in production");
  }
  if (env.TURN_URLS && !env.TURN_SECRET) throw new Error("TURN_SECRET is required when TURN_URLS is set");
  const relayAddress = env.RELAY_ADDRESS ?? (env.RAILWAY_TCP_PROXY_DOMAIN && env.RAILWAY_TCP_PROXY_PORT ? `${env.RAILWAY_TCP_PROXY_DOMAIN}:${env.RAILWAY_TCP_PROXY_PORT}` : undefined);
  if (env.RELAY_PORT && !relayAddress) throw new Error("RELAY_PORT needs a TCP proxy on Railway, or RELAY_ADDRESS elsewhere");
  const { protocol, host } = new URL(env.PUBLIC_URL);
  return {
    production,
    test: env.NODE_ENV === "test",
    host: env.HOST,
    port: env.PORT,
    publicUrl: env.PUBLIC_URL.replace(/\/$/, ""),
    /** The website, with and without www: hosting providers differ in which of the two they redirect to. */
    origins: new Set([host, host.startsWith("www.") ? host.slice(4) : `www.${host}`].map((h) => `${protocol}//${h}`)),
    databaseUrl: env.DATABASE_URL,
    dataDir: env.DATA_DIR,
    secret: env.APP_SECRET ?? (env.NODE_ENV === "development" ? "development-only-secret-not-for-production" : randomBytes(32).toString("hex")),
    trustProxy: env.TRUST_PROXY || !!env.CLIENT_IP_HEADER,
    clientIpHeader: env.CLIENT_IP_HEADER,
    resetPasswordFor: env.RESET_PASSWORD_FOR,
    allowSignup: env.ALLOW_SIGNUP,
    stunUrls: list(env.STUN_URLS),
    turnUrls: list(env.TURN_URLS),
    turnSecret: env.TURN_SECRET,
    relay: env.RELAY_PORT && relayAddress ? { port: env.RELAY_PORT, address: relayAddress } : null,
    downloadsDir: env.DOWNLOADS_DIR,
    downloadsRepo: env.DOWNLOADS_GITHUB_REPO,
    logLevel: env.LOG_LEVEL,
  };
}
export type Config = ReturnType<typeof loadConfig>;
