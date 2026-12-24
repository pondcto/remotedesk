import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage } from "electron";
import { DEFAULT_POLICY, Policy } from "@remotemorrow/protocol";
import type { Failures } from "./gate.ts";

export interface Pairing { token: string; deviceId: string; publicId: string; name: string; owner: string }
interface Saved {
  pairing: Pairing | null;
  policy: Policy;
  pinHash: string | null;
  pinFailures: Failures;
  paused: boolean;
}

/** Settings on this computer. The device token is sealed with the operating system's keychain where there is one. */
export class Store {
  #path = join(app.getPath("userData"), "host.json");
  data: Saved = { pairing: null, policy: DEFAULT_POLICY, pinHash: null, pinFailures: {}, paused: false };

  constructor() {
    let raw: string;
    try {
      raw = readFileSync(this.#path, "utf8");
    } catch {
      return; // First run.
    }
    const saved = JSON.parse(raw);
    const token = saved.pairing?.token as { sealed?: string; plain?: string } | undefined;
    let pairing: Pairing | null = null;
    if (token) {
      try {
        pairing = { ...saved.pairing, token: token.sealed ? safeStorage.decryptString(Buffer.from(token.sealed, "base64")) : token.plain };
      } catch {
        // Copied from another computer or account: the token is unreadable here, so pair again.
      }
    }
    // Without a readable pairing nothing else in the file belongs to this computer.
    if (pairing) this.data = { ...this.data, ...saved, policy: Policy.catch(DEFAULT_POLICY).parse(saved.policy), pairing };
  }

  save(change: Partial<Saved> = {}): void {
    Object.assign(this.data, change);
    const { pairing } = this.data;
    const token = pairing && (safeStorage.isEncryptionAvailable()
      ? { sealed: safeStorage.encryptString(pairing.token).toString("base64") } : { plain: pairing.token });
    writeFileSync(`${this.#path}.tmp`, JSON.stringify({ ...this.data, pairing: pairing && { ...pairing, token } }), { mode: 0o600 });
    renameSync(`${this.#path}.tmp`, this.#path);
  }

  /** Unpairing also forgets the PIN: whoever pairs this computer next must not inherit it. */
  forget(): void {
    this.save({ pairing: null, pinHash: null, pinFailures: {}, policy: DEFAULT_POLICY, paused: false });
  }
}
