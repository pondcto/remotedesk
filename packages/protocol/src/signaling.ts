import { z } from "zod";
import { OS, Permissions, Policy } from "./common.ts";

/**
 * Messages exchanged with the RemoteMorrow server over WebSocket. The server introduces the two
 * peers and relays `signal` payloads; screen, input, files and terminal data never pass through it.
 */

const sessionId = z.uuid();
const Fingerprint = z.string().regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
const Nonce = z.string().regex(/^[0-9a-f]{64}$/);

export const Signal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("commit"), commit: Nonce }),
  z.object({ kind: z.literal("key"), fingerprint: Fingerprint, nonce: Nonce }),
  z.object({ kind: z.literal("reveal"), fingerprint: Fingerprint, nonce: Nonce }),
  /** Reconnecting can take several offers. An answer carries the number of the one it belongs to. */
  z.object({ kind: z.literal("offer"), sdp: z.string().max(100_000), number: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("answer"), sdp: z.string().max(100_000), number: z.number().int().nonnegative() }),
  z.object({
    kind: z.literal("ice"),
    candidate: z.object({
      candidate: z.string().max(2000),
      sdpMid: z.string().max(64).nullable().optional(),
      sdpMLineIndex: z.number().int().nullable().optional(),
      usernameFragment: z.string().max(256).nullable().optional(),
    }).nullable(),
  }),
]);
export type Signal = z.infer<typeof Signal>;

export const IceServer = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});
export type IceServer = z.infer<typeof IceServer>;

export const Requester = z.object({
  name: z.string(),
  /** Null for a guest with an access code, who has no account. */
  username: z.string().nullable(),
  kind: z.enum(["owner", "admin", "shared", "guest"]),
  ip: z.string(),
});
export type Requester = z.infer<typeof Requester>;

export const AuditAction = z.enum([
  "remote_control", "terminal", "file_transfer", "process_ended", "system_action", "session_denied",
]);
export type AuditAction = z.infer<typeof AuditAction>;

export const HostInfo = z.object({
  hostname: z.string().max(255),
  os: OS,
  osVersion: z.string().max(120),
  clientVersion: z.string().max(40),
  localIp: z.string().max(64),
  unattended: z.boolean(),
});
export type HostInfo = z.infer<typeof HostInfo>;

export const HostToServer = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), info: HostInfo }),
  z.object({ type: z.literal("signal"), sessionId, signal: Signal }),
  z.object({
    type: z.literal("session.state"),
    sessionId,
    state: z.enum(["active", "denied", "ended"]),
    reason: z.string().max(200).optional(),
    bytes: z.number().nonnegative().optional(),
    /** The computer expects to be back shortly. */
    retry: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("audit"),
    sessionId,
    action: AuditAction,
    detail: z.string().max(500),
    durationMs: z.number().nonnegative().optional(),
    ok: z.boolean(),
  }),
  z.object({ type: z.literal("access-code.create") }),
  z.object({ type: z.literal("access-code.revoke") }),
  z.object({ type: z.literal("unpair") }),
]);
export type HostToServer = z.infer<typeof HostToServer>;

export type ServerToHost =
  | { type: "hello"; device: { id: string; publicId: string; name: string }; owner: string; policy: Policy }
  | { type: "policy"; policy: Policy }
  | { type: "unattended.disable" }
  | {
      type: "session.incoming"; sessionId: string; requester: Requester; allowed: Permissions;
      iceServers: IceServer[];
    }
  | { type: "signal"; sessionId: string; signal: Signal }
  | { type: "session.end"; sessionId: string; reason: string }
  | { type: "access-code"; code: string; expiresAt: string }
  | { type: "access-code.cleared" }
  | { type: "removed" };

export const ClientToServer = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.request"), deviceId: z.uuid() }),
  /** Re-attach to a session after this socket dropped, so ICE restarts can still be relayed. */
  z.object({ type: z.literal("session.resume"), sessionId }),
  z.object({ type: z.literal("signal"), sessionId, signal: Signal }),
  z.object({ type: z.literal("session.end"), sessionId, reason: z.string().max(200).optional() }),
]);
export type ClientToServer = z.infer<typeof ClientToServer>;

export interface DevicePresence {
  deviceId: string;
  online: boolean;
  latencyMs: number | null;
  activeSessions: { id: string; by: string }[];
}

export interface SessionDevice {
  id: string; publicId: string; name: string; os: OS; osVersion: string; clientVersion: string;
  localIp: string; unattended: boolean; latencyMs: number | null;
}

export type ServerToClient =
  /** Sent every few seconds. Page scripts can't see protocol-level pings, so this is how they notice a dead connection. */
  | { type: "beat" }
  | { type: "hello"; presence: DevicePresence[]; onlineClients: number }
  | { type: "presence"; presence: DevicePresence }
  | { type: "devices.changed" }
  | { type: "paired"; pairingId: string; deviceId: string; name: string }
  | { type: "clients"; onlineClients: number }
  | {
      type: "session.created"; sessionId: string; device: SessionDevice; allowed: Permissions;
      policy: Policy; iceServers: IceServer[]; requester: Requester;
    }
  | { type: "signal"; sessionId: string; signal: Signal }
  | { type: "session.ended"; sessionId: string; reason: string; retry?: boolean }
  | { type: "error"; code: string; message: string };
