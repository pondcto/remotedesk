import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import {
  APPROVAL_TIMEOUT_SECONDS, intersectPermissions, type DenyReason, type Permissions, type Policy, type Requester,
} from "@remotemorrow/protocol";

const derive = promisify<string, Buffer, number, object, Buffer>(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await derive(pin, salt, 32, COST)).toString("hex")}`;
}
export async function verifyPin(stored: string, pin: string): Promise<boolean> {
  const [salt, hash] = stored.split(":").map((h) => Buffer.from(h, "hex"));
  return !!salt && !!hash && timingSafeEqual(hash, await derive(pin, salt, 32, COST));
}
export const validPin = (pin: string) => /^\d{6,12}$/.test(pin) && !/^(\d)\1+$/.test(pin) && !"0123456789012".includes(pin) && !"9876543210987".includes(pin);

export type Failures = Record<string, { count: number; until: number }>;
const EVERYONE = "*";
const LOCK_MS = 15 * 60_000;

/** Wrong PINs per person, and across everyone in case someone controls several accounts. */
export class Lockout {
  /** Read afresh each time, as setting a new PIN replaces the record. */
  #load: () => Failures;
  #save: () => void;
  constructor(load: () => Failures, save: () => void) {
    this.#load = load;
    this.#save = save;
  }
  lockedUntil(who: string, now = Date.now()): number | null {
    const failures = this.#load();
    const until = Math.max(failures[who]?.until ?? 0, failures[EVERYONE]?.until ?? 0);
    return until > now ? until : null;
  }
  fail(who: string, now = Date.now()): void {
    for (const [key, allowed] of [[who, 5], [EVERYONE, 30]] as const) {
      const f = (this.#load()[key] ??= { count: 0, until: 0 });
      f.count++;
      // Each further round of failures doubles the wait, up to a day.
      if (f.count % allowed === 0) f.until = now + Math.min(LOCK_MS * 2 ** (f.count / allowed - 1), 24 * 3_600_000);
    }
    this.#save();
  }
  reset(who: string): void {
    delete this.#load()[who];
    delete this.#load()[EVERYONE];
    this.#save();
  }
}

export interface Approval { result: "allow" | "deny" | "timeout"; permissions: Permissions }
export type Decision =
  | { ok: true; permissions: Permissions; how: "PIN" | "Owner" | "Approved at the computer" }
  | { ok: false; reason: DenyReason; message: string; retry: boolean };

export interface GateDeps {
  policy(): Policy;
  pinHash(): string | null;
  paused(): boolean;
  lockout: Lockout;
  /** Shows the request on this computer and waits for its user. */
  ask(permissions: Permissions, seconds: number): Promise<Approval>;
  lockScreen(): void;
}

/**
 * Decides whether a viewer gets in. This runs on the computer being controlled, and nothing the server
 * says can skip it: entry takes either this computer's own PIN or a person here pressing Allow.
 */
export async function decide(
  deps: GateDeps, request: { requester: Requester; allowed: Permissions; wanted: Permissions; pin: string | undefined }, onPending: (seconds: number) => void,
): Promise<Decision> {
  const { requester, pin } = request;
  const permissions = intersectPermissions(request.allowed, request.wanted);
  if (deps.paused()) return { ok: false, reason: "paused", message: "Connections are paused on this computer.", retry: false };

  if (request.requester.kind === "owner" || request.requester.kind === "admin") return { ok: true, permissions, how: "Owner" };

  const policy = deps.policy();
  if (policy.autoApprove) return { ok: true, permissions, how: "Approved at the computer" };

  let pinOk = false;
  const hash = requester.kind === "guest" ? null : deps.pinHash();
  if (pin !== undefined && hash) {
    const who = requester.username ?? "guest";
    const locked = deps.lockout.lockedUntil(who);
    if (locked) {
      return { ok: false, reason: "locked_out", message: `Too many wrong PINs. Try again in ${Math.ceil((locked - Date.now()) / 60_000)} minutes, or leave the PIN empty to ask someone at the computer.`, retry: true };
    }
    pinOk = await verifyPin(hash, pin);
    if (!pinOk) {
      deps.lockout.fail(who);
      return { ok: false, reason: "bad_pin", message: "That PIN isn't right.", retry: true };
    }
    deps.lockout.reset(who);
  }

  if (pinOk && !policy.requireLocalApproval) return { ok: true, permissions, how: "PIN" };

  onPending(APPROVAL_TIMEOUT_SECONDS);
  const answer = await deps.ask(permissions, APPROVAL_TIMEOUT_SECONDS);
  if (answer.result === "allow") return { ok: true, permissions: intersectPermissions(permissions, answer.permissions), how: "Approved at the computer" };
  if (answer.result === "deny") return { ok: false, reason: "declined", message: "The request was declined at the computer.", retry: false };
  if (pinOk && policy.noResponseAction === "allow_with_pin") return { ok: true, permissions, how: "PIN" };
  if (policy.requireLocalApproval && policy.noResponseAction === "lock") deps.lockScreen();
  return { ok: false, reason: "timeout", message: "Nobody answered at the computer.", retry: true };
}
