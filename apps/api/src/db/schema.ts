import type { Permissions, Policy } from "@remotemorrow/protocol";
import { bigint, bigserial, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();

export const users = pgTable("users", {
  id: id(),
  /** Always lower case, so that nobody can pass for someone else with a capital letter. */
  username: text("username").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["user", "admin"] }).notNull().default("user"),
  totpSecret: text("totp_secret"),
  totpEnabledAt: at("totp_enabled_at"),
  /** Last accepted time step, so a code can't be replayed inside its validity window. */
  totpLastStep: integer("totp_last_step").notNull().default(0),
  policy: jsonb("policy").$type<Policy>().notNull(),
  disabledAt: at("disabled_at"),
  createdAt: createdAt(),
});

export const recoveryCodes = pgTable("recovery_codes", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  usedAt: at("used_at"),
}, (t) => [index("recovery_codes_user").on(t.userId)]);

export const authSessions = pgTable("auth_sessions", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  mfa: boolean("mfa").notNull(),
  /** "Remember this device": stays signed in for as long as it keeps being used. */
  remember: boolean("remember").notNull().default(false),
  ip: text("ip").notNull(),
  userAgent: text("user_agent").notNull(),
  createdAt: createdAt(),
  lastSeenAt: at("last_seen_at").notNull().defaultNow(),
  expiresAt: at("expires_at").notNull(),
}, (t) => [index("auth_sessions_user").on(t.userId)]);

/** Links an administrator hands to someone who forgot their password. */
export const passwordResets = pgTable("password_resets", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
});

export const groups = pgTable("groups", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
}, (t) => [uniqueIndex("groups_user_name").on(t.userId, t.name)]);

export const devices = pgTable("devices", {
  id: id(),
  publicId: text("public_id").notNull().unique(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").references(() => groups.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  tags: text("tags").array().notNull().default([]),
  hostname: text("hostname").notNull(),
  os: text("os", { enum: ["windows", "macos", "linux"] }).notNull(),
  osVersion: text("os_version").notNull(),
  clientVersion: text("client_version").notNull(),
  localIp: text("local_ip").notNull(),
  publicIp: text("public_ip").notNull(),
  unattended: boolean("unattended").notNull().default(false),
  tokenHash: text("token_hash").notNull().unique(),
  lastSeenAt: at("last_seen_at"),
  createdAt: createdAt(),
}, (t) => [index("devices_owner").on(t.ownerId)]);

export const pairingCodes = pgTable("pairing_codes", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(),
  name: text("name"),
  groupId: uuid("group_id").references(() => groups.id, { onDelete: "set null" }),
  unattended: boolean("unattended").notNull().default(false),
  expiresAt: at("expires_at").notNull(),
}, (t) => [index("pairing_codes_user").on(t.userId)]);

export const accessCodes = pgTable("access_codes", {
  deviceId: uuid("device_id").primaryKey().references(() => devices.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: at("expires_at").notNull(),
});

export const shares = pgTable("shares", {
  id: id(),
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  /** Who may use it. Tied to the account, not its name, so nobody inherits it by taking the name later. */
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  permissions: jsonb("permissions").$type<Permissions>().notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("shares_device_user").on(t.deviceId, t.userId), index("shares_user").on(t.userId)]);

export const remoteSessions = pgTable("remote_sessions", {
  id: id(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  deviceId: uuid("device_id").references(() => devices.id, { onDelete: "set null" }),
  deviceName: text("device_name").notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  actorName: text("actor_name").notNull(),
  kind: text("kind", { enum: ["owner", "admin", "shared", "guest"] }).notNull(),
  ip: text("ip").notNull(),
  status: text("status", { enum: ["pending", "active", "denied", "ended"] }).notNull().default("pending"),
  endReason: text("end_reason"),
  bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
  createdAt: createdAt(),
  startedAt: at("started_at"),
  endedAt: at("ended_at"),
}, (t) => [index("remote_sessions_owner").on(t.ownerId, t.createdAt), index("remote_sessions_status").on(t.status)]);

export const auditEvents = pgTable("audit_events", {
  id: id(),
  /** Settles the order of entries written in the same instant. */
  seq: bigserial("seq", { mode: "number" }).notNull(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionId: uuid("session_id"),
  deviceName: text("device_name"),
  actorName: text("actor_name").notNull(),
  action: text("action").notNull(),
  detail: text("detail").notNull(),
  durationMs: bigint("duration_ms", { mode: "number" }),
  ip: text("ip").notNull(),
  status: text("status", { enum: ["success", "completed", "denied", "failed"] }).notNull(),
  createdAt: createdAt(),
}, (t) => [index("audit_events_owner").on(t.ownerId, t.createdAt), index("audit_events_session").on(t.sessionId)]);

export const webhooks = pgTable("webhooks", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  active: boolean("active").notNull().default(true),
  lastStatus: text("last_status"),
  lastDeliveryAt: at("last_delivery_at"),
  createdAt: createdAt(),
}, (t) => [index("webhooks_user").on(t.userId)]);
